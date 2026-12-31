/*
 * Synexa Desk chat widget (mascot version).
 * Add to any website (before </body>):
 *   <script src="https://YOUR-API/widget.js" data-token="web_xxxxx" defer></script>
 * Optional attributes:
 *   data-name="…" data-email="…"   the logged-in customer (e.g. Shopify)
 *
 * Screens: sign-in (only if the inbox has a pre-chat form) → chat list → chat.
 * A "chat" is one ticket: the server sends ticket_id with every message.
 */
(function () {
  var script = document.currentScript;
  var TOKEN = script && script.dataset.token;
  if (!TOKEN) return console.warn('Synexa Desk widget: data-token is missing');
  var API = script.dataset.api || new URL(script.src).origin;
  var STORAGE_KEY = 'omnidesk:' + TOKEN;
  var KNOWN = { name: script.dataset.name, email: script.dataset.email };
  var MAX_FILE_MB = 25; // the server decides in the end (Super Admin → Settings → maximum file upload size)
  var DEFAULT_GREETING = 'Assalam o Alaikum! Hum aap ki kya madad kar sakte hain?';
  var COLORS = ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#0891b2'];

  var visitorToken = readStored();
  var socket = null;
  var prechat = null;          // the inbox's sign-in form, if any
  var greeting = DEFAULT_GREETING;
  var baseTitle = 'Support';   // the header title on the list screen
  var userName = KNOWN.name || '';
  var allMessages = [];        // every message of this visitor, oldest first
  var shown = {};              // message ids already stored
  var lastId = null;
  var statusByChat = {};       // ticket id → ticket status
  var unreadByChat = {};       // ticket id → agent messages not read yet
  var pending = [];            // messages being sent: { text, chat, failed }
  var activeChat = null;       // a ticket id, 'new' (not sent yet) or null (list screen)
  var typingChat = null;       // the chat where we wait for a reply: shows the three moving dots
  var typingTimer = null;

  // ---------- small helpers ----------
  function readStored() { try { return localStorage.getItem(STORAGE_KEY) || null; } catch (e) { return null; } }
  function remember(value) { try { value ? localStorage.setItem(STORAGE_KEY, value) : localStorage.removeItem(STORAGE_KEY); } catch (e) {} }

  function api(path, options) {
    options = options || {};
    var headers = options.body instanceof FormData ? {} : { 'content-type': 'application/json' };
    if (visitorToken) headers['x-visitor-token'] = visitorToken;
    return fetch(API + path, { method: options.method || 'GET', headers: headers, body: options.body }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) { visitorToken = null; remember(null); }
        if (!res.ok) throw new Error(Array.isArray(data.message) ? data.message[0] : data.message || 'Something went wrong');
        return data;
      });
    });
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text; // textContent: customer text is never run as HTML
    return node;
  }

  function mascot(extraClass) {
    var holder = el('span', extraClass || 'mascot');
    holder.innerHTML = '<svg viewBox="0 0 140 160"><use href="#boy"/></svg>';
    return holder;
  }

  function timeOf(iso) {
    var d = new Date(iso), now = new Date();
    if (isNaN(d)) return '';
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function colorFor(text) {
    var h = 0;
    for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return COLORS[h % COLORS.length];
  }

  function isMine(m) { return m.kind === 'incoming'; } // "incoming" = from the customer = me

  function statusOf(ticketStatus) {
    if (ticketStatus === 'solved' || ticketStatus === 'closed') return 'closed';
    if (ticketStatus === 'pending' || ticketStatus === 'on_hold') return 'pending';
    return 'open';
  }

  // ---------- the UI lives in a shadow root, so the shop's CSS can't break it ----------
  var BOY =
    '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><symbol id="boy" viewBox="0 0 140 160">' +
    '<path d="M26 160 Q26 110 70 104 Q114 110 114 160 Z" fill="#3A6B4C"/>' +
    '<path d="M44 118 Q70 132 96 118 L96 128 Q70 142 44 128 Z" fill="#2D5A3D" opacity=".55"/>' +
    '<path d="M48 140 Q70 150 92 140 L96 160 L44 160 Z" fill="#1e40af" opacity=".45"/>' +
    '<ellipse cx="70" cy="106" rx="27" ry="10" fill="#2D5A3D"/>' +
    '<line x1="62" y1="112" x2="61" y2="128" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>' +
    '<line x1="78" y1="112" x2="79" y2="128" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>' +
    '<circle cx="61" cy="129" r="2.2" fill="#fff"/><circle cx="79" cy="129" r="2.2" fill="#fff"/>' +
    '<path d="M34 120 Q24 138 28 156" stroke="#3A6B4C" stroke-width="15" stroke-linecap="round" fill="none"/>' +
    '<circle cx="28" cy="158" r="7.5" fill="#fcd5b0"/>' +
    '<circle cx="40" cy="76" r="5.5" fill="#f4bf94"/><circle cx="100" cy="76" r="5.5" fill="#f4bf94"/>' +
    '<circle cx="70" cy="72" r="31" fill="#fcd5b0"/>' +
    '<ellipse cx="58" cy="78" rx="3.4" ry="4" fill="#0f172a"/><ellipse cx="82" cy="78" rx="3.4" ry="4" fill="#0f172a"/>' +
    '<circle cx="59.2" cy="76.6" r="1.1" fill="#fff"/><circle cx="83.2" cy="76.6" r="1.1" fill="#fff"/>' +
    '<circle cx="50" cy="88" r="5" fill="#fca5a5" opacity=".55"/><circle cx="90" cy="88" r="5" fill="#fca5a5" opacity=".55"/>' +
    '<path d="M61 90 Q70 99 79 90" stroke="#9a3412" stroke-width="2.6" fill="none" stroke-linecap="round"/>' +
    '<path d="M37 66 Q38 30 70 28 Q102 30 103 66 Q70 58 37 66 Z" fill="#f59e0b"/>' +
    '<path d="M33 66 Q70 54 116 68 Q104 78 70 71 Q46 70 33 66 Z" fill="#d97706"/>' +
    '<circle cx="70" cy="28.5" r="3.4" fill="#d97706"/>' +
    '<rect x="49" y="38" width="42" height="15" rx="5" fill="#fff"/>' +
    '<text x="70" y="48.8" text-anchor="middle" font-size="8.6" font-weight="800" fill="#2D5A3D" font-family="Arial, Helvetica, sans-serif">Need help</text>' +
    '<g class="wave">' +
    '<path d="M100 116 Q124 104 122 74" stroke="#3A6B4C" stroke-width="16" stroke-linecap="round" fill="none"/>' +
    '<circle cx="122" cy="66" r="9.5" fill="#fcd5b0"/>' +
    '<path d="M114 62 Q113 54 117 53 M120 57 Q120 49 124 49 M127 58 Q129 52 132 53" stroke="#fcd5b0" stroke-width="4.2" stroke-linecap="round" fill="none"/>' +
    '</g></symbol></defs></svg>';

  var CSS =
    ':host{--c:#3A6B4C;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a}' +
    '*{box-sizing:border-box;font-family:inherit}' +
    '.mascot{display:block}' +
    // mascot button + speech bubble
    '.launcher{position:absolute;right:0;bottom:0;width:104px;height:118px;border:0;padding:0;background:transparent;cursor:pointer;filter:drop-shadow(0 8px 14px rgba(15,23,42,.22));transition:transform .2s}' +
    '.launcher:hover{transform:translateY(-4px) scale(1.04)}' +
    '.launcher .mascot,.launcher svg{display:block;width:100%;height:100%;overflow:visible}' +
    '.wave{transform-origin:100px 112px;animation:wave 1.6s ease-in-out infinite}' +
    '@keyframes wave{0%,100%{transform:rotate(0)}25%{transform:rotate(-10deg)}55%{transform:rotate(8deg)}80%{transform:rotate(-5deg)}}' +
    '.badge{position:absolute;top:6px;left:6px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#ef4444;color:#fff;font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;border:2px solid #fff}' +
    '.bubble{position:absolute;right:112px;bottom:48px;white-space:nowrap;background:#fff;padding:9px 14px;border-radius:14px 14px 4px 14px;font-size:13px;font-weight:600;box-shadow:0 8px 24px rgba(15,23,42,.15),0 0 0 1px rgba(15,23,42,.05);opacity:0;transform:translateY(6px);pointer-events:none;transition:all .3s}' +
    '.bubble.on{opacity:1;transform:none}' +
    // chat window
    '.modal{display:none;flex-direction:column;position:absolute;right:0;bottom:128px;width:372px;max-width:calc(100vw - 24px);height:580px;max-height:calc(100vh - 160px);background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 24px 60px rgba(15,23,42,.2),0 0 0 1px rgba(15,23,42,.06)}' +
    '.modal.open{display:flex;animation:rise .2s ease}' +
    '@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}' +
    '.header{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid #f1f5f9}' +
    '.header-avatar{width:40px;height:40px;border-radius:50%;background:#DCEBE1;overflow:hidden;flex-shrink:0;position:relative}' +
    '.header-avatar .mascot{position:absolute;left:2px;top:4px;width:36px}.header-avatar svg{display:block;width:100%}' +
    '.titles{flex:1;min-width:0}.titles h3{margin:0;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.titles p{margin:2px 0 0;font-size:12px;color:#16a34a;display:flex;align-items:center;gap:5px}' +
    '.titles p::before{content:"";width:7px;height:7px;border-radius:50%;background:#22c55e}' +
    '.titles p.away-status{color:#64748b}.titles p.away-status::before{background:#cbd5e1}' +
    '.icon-btn{border:0;background:#f8fafc;width:32px;height:32px;border-radius:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;color:#475569;flex-shrink:0}' +
    '.icon-btn:hover{background:#eef2f7}' +
    '.away{display:none;background:#fef3c7;color:#78350f;font-size:12px;padding:8px 16px}' +
    '.screen{display:none;flex:1;flex-direction:column;min-height:0}.screen.active{display:flex}' +
    // sign-in
    '.signin{padding:22px;gap:12px;overflow-y:auto}.hero{display:flex;justify-content:center}.hero .mascot{width:96px}.hero svg{display:block;width:100%}' +
    '.signin h4{margin:0;font-size:20px;text-align:center}.signin p{margin:0 0 6px;color:#64748b;font-size:14px;text-align:center}' +
    'input,textarea{width:100%;padding:12px 14px;border:1px solid #e2e8f0;border-radius:12px;font-size:14px;outline:none;background:#fff;color:#0f172a}' +
    'input:focus,textarea:focus{border-color:var(--c);box-shadow:0 0 0 3px rgba(58,107,76,.12)}' +
    '.btn{width:100%;padding:12px;border:0;border-radius:12px;background:var(--c);color:#fff;font-size:14px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px}' +
    '.btn:hover{filter:brightness(.92)}.btn:disabled{opacity:.6;cursor:default}' +
    '.error{color:#dc2626;font-size:12px;min-height:16px;text-align:center}' +
    // chat list
    '.home{padding:14px 14px 0;gap:10px}' +
    '.greet{display:flex;align-items:center;gap:10px;background:linear-gradient(135deg,#EEF5F0,#DCEBE1);border-radius:14px;padding:10px 12px}' +
    '.greet .mascot{width:46px;flex-shrink:0}.greet svg{display:block;width:100%}.greet b{display:block;font-size:14px}.greet span.sub{font-size:12px;color:#475569}' +
    '.search{position:relative}.search svg{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:#94a3b8}.search input{padding-left:36px;background:#f8fafc}' +
    '.section{font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.06em;padding:2px 4px 0}' +
    '.list{flex:1;overflow-y:auto;margin:0 -14px;padding:0 8px 10px}' +
    '.item{display:flex;gap:11px;padding:11px 10px;border-radius:14px;cursor:pointer;align-items:center}.item:hover{background:#f8fafc}' +
    '.avatar{width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;flex-shrink:0;color:#fff;position:relative}' +
    '.dot{position:absolute;right:-1px;bottom:-1px;width:13px;height:13px;border-radius:50%;border:2px solid #fff}' +
    '.dot.open{background:#22c55e}.dot.pending{background:#f59e0b}.dot.closed{background:#cbd5e1}' +
    '.item-body{flex:1;min-width:0}.item-top{display:flex;justify-content:space-between;gap:8px;align-items:baseline}' +
    '.item-title{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.item-time{font-size:11px;color:#94a3b8;flex-shrink:0}' +
    '.item-bottom{display:flex;align-items:center;gap:8px;margin-top:2px}' +
    '.item-preview{font-size:13px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}' +
    '.unread{background:var(--c);color:#fff;font-size:10px;font-weight:700;border-radius:9px;min-width:18px;height:18px;padding:0 5px;display:inline-flex;align-items:center;justify-content:center}' +
    '.empty{text-align:center;color:#94a3b8;font-size:13px;padding:30px 10px}' +
    '.home-footer{padding:12px 14px 14px;border-top:1px solid #f1f5f9;margin:0 -14px}' +
    // chat
    '.messages{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:8px;background:#f8fafc}' +
    '.msg{max-width:78%;padding:10px 13px;border-radius:16px;font-size:14px;line-height:1.4;word-wrap:break-word;white-space:pre-wrap}' +
    '.msg small.who{display:block;font-size:11px;opacity:.7;margin-bottom:2px}' +
    '.msg .time{display:block;font-size:10px;opacity:.7;margin-top:4px;text-align:right}' +
    '.msg a.file{color:inherit;font-size:12px;text-decoration:underline;word-break:break-all}' +
    '.me{align-self:flex-end;background:var(--c);color:#fff;border-bottom-right-radius:4px}' +
    '.them{align-self:flex-start;background:#fff;border:1px solid #e2e8f0;border-bottom-left-radius:4px}' +
    '.pending{opacity:.6}.failed{background:#dc2626;cursor:pointer}' +
    '.typing{align-self:flex-start;display:flex;gap:4px;padding:13px 15px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;border-bottom-left-radius:4px}' +
    '.typing i{width:7px;height:7px;border-radius:50%;background:#94a3b8;animation:blink 1.2s infinite ease-in-out}' +
    '.typing i:nth-child(2){animation-delay:.2s}.typing i:nth-child(3){animation-delay:.4s}' +
    '@keyframes blink{0%,80%,100%{opacity:.35;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}' +
    '.chat-error{padding:0 14px 6px;background:#f8fafc}' +
    '.composer{display:flex;gap:8px;padding:12px;border-top:1px solid #f1f5f9;background:#fff}' +
    '.composer textarea{flex:1;resize:none;height:42px;max-height:110px;padding:11px 14px}' +
    '.attach{width:42px;height:42px;border:0;border-radius:12px;background:#f1f5f9;color:#475569;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}.attach:hover{background:#e2e8f0}' +
    '.send{width:42px;height:42px;border:0;border-radius:12px;background:var(--c);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}' +
    // widget on the left side of the page
    ':host(.left) .launcher,:host(.left) .modal{right:auto;left:0}:host(.left) .bubble{right:auto;left:112px;border-radius:14px 14px 14px 4px}' +
    '@media (max-width:480px){.modal{position:fixed;right:0;bottom:0;left:auto;width:100vw;max-width:100vw;height:100vh;max-height:100vh;border-radius:0}.launcher{width:82px;height:94px}.bubble{right:90px;bottom:38px}}';

  var host = el('div');
  host.style.cssText = 'position:fixed;bottom:14px;right:18px;width:0;height:0;z-index:2147483000';
  var root = host.attachShadow({ mode: 'open' });
  root.innerHTML =
    '<style>' + CSS + '</style>' + BOY +
    '<div class="bubble">Madad chahiye? 👋</div>' +
    '<button class="launcher" aria-label="Open chat"><span class="badge"></span></button>' +
    '<div class="modal" role="dialog" aria-label="Support chat">' +
      '<div class="header">' +
        '<button class="icon-btn back" style="display:none" aria-label="Back"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg></button>' +
        '<div class="header-avatar"></div>' +
        '<div class="titles"><h3>Support</h3><p>Online</p></div>' +
        '<button class="icon-btn close" aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 6L6 18M6 6l12 12"/></svg></button>' +
      '</div>' +
      '<div class="away"></div>' +
      '<div class="screen signin"></div>' +
      '<div class="screen home">' +
        '<div class="greet"><span class="greet-art"></span><div><b class="greet-name">Hi! 👋</b><span class="sub">Purani chats dekhein ya nayi shuru karein</span></div></div>' +
        '<div class="search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><input class="search-input" placeholder="Search conversations"></div>' +
        '<div class="section">Previous chats</div>' +
        '<div class="list"></div>' +
        '<div class="home-footer"><button class="btn new-chat"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg> New chat</button></div>' +
      '</div>' +
      '<div class="screen chat">' +
        '<div class="messages"></div>' +
        '<div class="error chat-error"></div>' +
        '<form class="composer">' +
          '<button class="attach" type="button" aria-label="Attach a file"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/></svg></button>' +
          '<input class="file-input" type="file" hidden accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv">' +
          '<textarea placeholder="Type a message…" rows="1"></textarea>' +
          '<button class="send" type="submit" aria-label="Send"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg></button></form>' +
      '</div>' +
    '</div>';

  function $(selector) { return root.querySelector(selector); }
  var launcher = $('.launcher'), badge = $('.badge'), bubble = $('.bubble'), modal = $('.modal');
  var backButton = $('.back'), titleEl = $('.titles h3'), statusEl = $('.titles p'), away = $('.away');
  var signinScreen = $('.signin'), homeScreen = $('.home'), chatScreen = $('.chat');
  var list = $('.list'), searchInput = $('.search-input');
  var messagesBox = $('.messages'), chatError = $('.chat-error'), composer = $('.composer'), input = $('textarea'), attachButton = $('.attach'), fileInput = $('.file-input');

  launcher.prepend(mascot());
  $('.header-avatar').append(mascot());
  $('.greet-art').append(mascot());

  function isOpen() { return modal.classList.contains('open'); }
  function openChat() {
    bubble.classList.remove('on');
    modal.classList.add('open');
    updateBadge();
    openFirstScreen();
  }
  function closeChat() { modal.classList.remove('open'); activeChat = null; }

  // ---------- "typing" dots: shown from the moment we send until a reply arrives (or 45 seconds pass) ----------
  function startTyping(chat) {
    typingChat = chat;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, 45000);
    renderMessages();
  }
  function stopTyping() {
    if (typingChat === null) return;
    typingChat = null;
    clearTimeout(typingTimer);
    if (chatScreen.classList.contains('active')) renderMessages();
  }

  // ---------- chats (one ticket = one chat) ----------
  function chats() {
    var byId = {};
    allMessages.forEach(function (m) {
      var chat = byId[m.ticket_id] || (byId[m.ticket_id] = { id: m.ticket_id, messages: [] });
      chat.messages.push(m);
      chat.updatedAt = m.created_at;
    });
    return Object.keys(byId).map(function (id) {
      var chat = byId[id];
      var first = chat.messages.filter(isMine)[0] || chat.messages[0];
      chat.title = first.content.slice(0, 40) || 'Chat';
      chat.status = statusOf(statusByChat[id]);
      chat.unread = unreadByChat[id] || 0;
      return chat;
    }).sort(function (a, b) { return new Date(b.updatedAt) - new Date(a.updatedAt); });
  }

  function findChat(id) { return chats().filter(function (c) { return c.id === id; })[0]; }

  function totalUnread() {
    return Object.keys(unreadByChat).reduce(function (n, id) { return n + unreadByChat[id]; }, 0);
  }
  function updateBadge() {
    var count = totalUnread();
    badge.textContent = count > 9 ? '9+' : count;
    badge.style.display = count > 0 && !isOpen() ? 'flex' : 'none';
  }

  // ---------- screens ----------
  function showScreen(name) {
    signinScreen.classList.toggle('active', name === 'signin');
    homeScreen.classList.toggle('active', name === 'home');
    chatScreen.classList.toggle('active', name === 'chat');
    backButton.style.display = name === 'chat' ? 'flex' : 'none';
    render();
    if (name === 'chat') setTimeout(function () { input.focus(); }, 50);
  }

  function openFirstScreen() {
    if (!visitorToken && prechat) return showScreen('signin');
    if (allMessages.length === 0) return openNewChat();
    activeChat = null;
    showScreen('home');
  }

  function openNewChat() { activeChat = 'new'; showScreen('chat'); }
  function openOldChat(id) {
    activeChat = id;
    unreadByChat[id] = 0;
    updateBadge();
    showScreen('chat');
  }

  function renderHeader() {
    if (activeChat) {
      var chat = findChat(activeChat);
      titleEl.textContent = chat ? chat.title : 'New chat';
    } else {
      titleEl.textContent = baseTitle;
    }
  }

  function renderList() {
    $('.greet-name').textContent = 'Hi' + (userName ? ' ' + userName.split(' ')[0] : '') + '! 👋';
    var query = searchInput.value.trim().toLowerCase();
    var items = chats().filter(function (c) {
      if (!query) return true;
      return c.title.toLowerCase().indexOf(query) > -1 || c.messages.some(function (m) { return m.content.toLowerCase().indexOf(query) > -1; });
    });
    list.textContent = '';
    if (!items.length) {
      list.append(el('div', 'empty', query ? 'Koi chat nahi mili' : 'Abhi koi chat nahi. "New chat" dabayein.'));
      return;
    }
    items.forEach(function (c) {
      var last = c.messages[c.messages.length - 1];
      var item = el('div', 'item');
      var avatar = el('div', 'avatar', (c.title[0] || 'C').toUpperCase());
      avatar.style.background = colorFor(c.title);
      avatar.append(el('span', 'dot ' + c.status));
      var top = el('div', 'item-top');
      top.append(el('span', 'item-title', c.title), el('span', 'item-time', timeOf(c.updatedAt)));
      var bottom = el('div', 'item-bottom');
      bottom.append(el('span', 'item-preview', (isMine(last) ? 'You: ' : '') + last.content));
      if (c.unread) bottom.append(el('span', 'unread', String(c.unread)));
      var body = el('div', 'item-body');
      body.append(top, bottom);
      item.append(avatar, body);
      item.onclick = function () { openOldChat(c.id); };
      list.append(item);
    });
  }

  // Text with clickable links (for example the satisfaction survey link). Only http(s) addresses become links.
  function appendWithLinks(parent, text) {
    text.split(/(https?:\/\/[^\s]+)/g).forEach(function (part, i) {
      if (i % 2 === 0) {
        if (part) parent.append(document.createTextNode(part));
        return;
      }
      var link = el('a', 'file', part);
      link.href = part;
      link.target = '_blank';
      link.rel = 'noopener';
      parent.append(link);
    });
  }

  function messageRow(m) {
    var mine = isMine(m);
    var row = el('div', 'msg ' + (mine ? 'me' : 'them'));
    if (!mine && m.sender_name) row.append(el('small', 'who', m.sender_name));
    appendWithLinks(row, m.content);
    // Files the agent sent: a link to each (only links from our own server, opened in a new tab)
    (m.attachments || []).forEach(function (file) {
      if (!/^https?:\/\//.test(file.url)) return;
      var link = el('a', 'file', '📎 ' + file.name);
      link.href = file.url;
      link.target = '_blank';
      link.rel = 'noopener';
      row.append(el('br'), link);
    });
    row.append(el('span', 'time', timeOf(m.created_at)));
    return row;
  }

  function renderMessages() {
    messagesBox.textContent = '';
    var chat = activeChat && activeChat !== 'new' ? findChat(activeChat) : null;
    if (!chat) messagesBox.append(el('div', 'msg them', (greeting + '').replace('{name}', userName)));
    if (chat) chat.messages.forEach(function (m) { messagesBox.append(messageRow(m)); });
    pending.filter(function (p) { return p.chat === activeChat; }).forEach(function (p) {
      var row = el('div', 'msg me ' + (p.failed ? 'failed' : 'pending'), p.text);
      if (p.failed) {
        row.append(el('span', 'time', 'Failed · tap to retry'));
        row.onclick = function () { startTyping(p.chat); deliver(p); };
      }
      messagesBox.append(row);
    });
    if (typingChat !== null && typingChat === activeChat) {
      var dots = el('div', 'typing');
      dots.append(el('i'), el('i'), el('i'));
      messagesBox.append(dots);
    }
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  function render() {
    renderHeader();
    if (homeScreen.classList.contains('active')) renderList();
    if (chatScreen.classList.contains('active')) renderMessages();
    updateBadge();
  }

  // ---------- messages from the server ----------
  function addMessage(m, isLive) {
    if (!m || shown[m.id]) return;
    shown[m.id] = true;
    allMessages.push(m);
    // A live reply can arrive before the answer to our own send: keep everything in time order
    allMessages.sort(function (a, b) { return new Date(a.created_at) - new Date(b.created_at); });
    lastId = allMessages[allMessages.length - 1].id;
    if (m.ticket_status) statusByChat[m.ticket_id] = m.ticket_status;
    // A reply to a brand-new chat can arrive before the server answers our own send: this message tells us the ticket
    if (isLive && activeChat === 'new' && pending.some(function (p) { return p.chat === 'new'; })) {
      activeChat = m.ticket_id;
      pending.forEach(function (p) { if (p.chat === 'new') p.chat = m.ticket_id; });
      if (typingChat === 'new') typingChat = m.ticket_id;
    }
    if (!isMine(m) && m.ticket_id === typingChat) stopTyping(); // the reply is here
    var watching = isOpen() && activeChat === m.ticket_id;
    if (isLive && !isMine(m) && !watching) unreadByChat[m.ticket_id] = (unreadByChat[m.ticket_id] || 0) + 1;
    render();
  }

  function loadMissed() {
    if (!visitorToken) return Promise.resolve();
    var after = lastId ? '&after=' + lastId : '';
    return api('/widget/messages?token=' + encodeURIComponent(TOKEN) + after).then(function (rows) {
      rows.forEach(function (m) { addMessage(m, false); });
    });
  }

  // ---------- live replies (Socket.io) ----------
  function connect() {
    if (socket || !visitorToken) return;
    var start = function () {
      // websocket first: no extra round trips, and it works from any website
      socket = window.io(API + '/widget', { auth: { token: TOKEN, visitor_token: visitorToken }, transports: ['websocket', 'polling'] });
      socket.on('message.created', function (m) { addMessage(m, true); });
      // "ready" = the server put us in our room. Replies sent before that would be lost, so fetch what we missed now
      // (and again after every lost connection: the server sends "ready" each time).
      socket.on('ready', loadMissed);
    };
    if (window.io) return start();
    var s = document.createElement('script');
    s.src = API + '/socket.io/socket.io.js';
    s.onload = start;
    document.head.appendChild(s);
  }

  // ---------- first message: start a session (the customer is created) ----------
  function ensureSession(fields) {
    if (visitorToken) return Promise.resolve();
    var data = { token: TOKEN };
    ['name', 'email', 'phone'].forEach(function (k) { if (fields && fields[k]) data[k] = fields[k]; });
    return api('/widget/sessions', { method: 'POST', body: JSON.stringify(data) }).then(function (r) {
      visitorToken = r.visitor_token;
      remember(visitorToken);
      connect();
    });
  }

  // ---------- sending ----------
  function deliver(item) {
    item.failed = false;
    chatError.textContent = '';
    renderMessages();
    ensureSession(KNOWN)
      .then(function () {
        // "New chat" asks for a new ticket; an old chat writes into its own ticket
        if (item.file) return uploadFile(item);
        var body = { token: TOKEN, content: item.text };
        if (item.chat === 'new') body.new_chat = true;
        else body.ticket_id = item.chat;
        return api('/widget/messages', { method: 'POST', body: JSON.stringify(body) });
      })
      .then(function (m) {
        pending.splice(pending.indexOf(item), 1);
        if (activeChat === item.chat) activeChat = m.ticket_id; // a new chat now has its ticket
        if (typingChat === item.chat) typingChat = m.ticket_id;
        addMessage(m, false);
      })
      .catch(function (err) {
        item.failed = true;
        chatError.textContent = err.message;
        stopTyping();
        renderMessages();
      });
  }

  // A picture, video, PDF or document: sent as a form (the server checks the type and the size)
  function uploadFile(item) {
    var form = new FormData();
    form.append('token', TOKEN);
    form.append('file', item.file);
    if (item.chat === 'new') form.append('new_chat', 'true');
    else form.append('ticket_id', item.chat);
    return api('/widget/messages/file', { method: 'POST', body: form });
  }

  attachButton.onclick = function () { fileInput.click(); };
  fileInput.onchange = function () {
    var file = fileInput.files && fileInput.files[0];
    fileInput.value = ''; // the same file can be chosen again
    if (!file) return;
    if (file.size > MAX_FILE_MB * 1024 * 1024) return (chatError.textContent = 'This file is too big (up to ' + MAX_FILE_MB + ' MB)');
    if (pending.some(function (p) { return p.chat === 'new' && !p.failed; })) return;
    chatError.textContent = '';
    var item = { text: '📎 ' + file.name, file: file, chat: activeChat, failed: false };
    pending.push(item);
    startTyping(activeChat);
    deliver(item);
  };

  composer.onsubmit = function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    // A new chat gets its ticket from the first message: wait for it before sending the next one
    if (pending.some(function (p) { return p.chat === 'new' && !p.failed; })) return;
    input.value = '';
    input.style.height = '42px';
    var item = { text: text, chat: activeChat, failed: false };
    pending.push(item);
    startTyping(activeChat);
    deliver(item);
  };
  input.onkeydown = function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); composer.requestSubmit(); }
  };
  input.oninput = function () {
    input.style.height = '42px';
    input.style.height = Math.min(input.scrollHeight, 110) + 'px';
  };

  // ---------- sign-in screen (the inbox's pre-chat form: name / email before the chat starts) ----------
  function buildSignin() {
    var hero = el('div', 'hero');
    hero.append(mascot());
    signinScreen.append(hero, el('h4', '', 'Hi! Main aap ki madad karunga 👋'));
    signinScreen.append(el('p', '', prechat.message || 'Naam aur email dein taake hum aap se rabta kar sakein.'));

    var inputs = {};
    (prechat.fields || []).forEach(function (f) {
      if (f.enabled === false || ['name', 'email', 'phone'].indexOf(f.key) < 0) return;
      var field = el('input');
      field.placeholder = (f.label || f.key) + (f.required ? ' *' : '');
      field.type = f.key === 'email' ? 'email' : 'text';
      field.required = !!f.required;
      field.value = KNOWN[f.key] || '';
      inputs[f.key] = field;
      signinScreen.append(field);
    });

    var error = el('div', 'error');
    var go = el('button', 'btn', 'Continue');
    signinScreen.append(error, go);

    go.onclick = function () {
      var values = {};
      Object.keys(inputs).forEach(function (k) { values[k] = inputs[k].value.trim(); });
      if (inputs.name && inputs.name.required && !values.name) return (error.textContent = 'Naam zaroori hai');
      if (inputs.email && (inputs.email.required || values.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) return (error.textContent = 'Valid email dein');
      error.textContent = '';
      go.disabled = true;
      ensureSession(values)
        .then(function () { userName = values.name || userName; openNewChat(); })
        .catch(function (err) { error.textContent = err.message; })
        .then(function () { go.disabled = false; });
    };
  }

  // ---------- buttons ----------
  launcher.onclick = function () { isOpen() ? closeChat() : openChat(); };
  $('.close').onclick = closeChat;
  backButton.onclick = function () { activeChat = null; showScreen('home'); };
  $('.new-chat').onclick = openNewChat;
  searchInput.oninput = renderList;
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen()) closeChat(); });

  // ---------- start ----------
  api('/widget/config?token=' + encodeURIComponent(TOKEN))
    .then(function (c) {
      var look = c.widget || {};
      if (look.color) host.style.setProperty('--c', look.color);
      if (look.position === 'left') { host.style.right = ''; host.style.left = '18px'; host.classList.add('left'); }
      if (look.title) { baseTitle = look.title; titleEl.textContent = baseTitle; }
      if (c.greeting) greeting = c.greeting;
      if (!c.online) {
        statusEl.textContent = look.tagline || 'We will reply soon';
        statusEl.className = 'away-status';
      }
      if (!c.online && c.away_message) { away.textContent = c.away_message; away.style.display = 'block'; }
      if (c.prechat) { prechat = c.prechat; if (!visitorToken) buildSignin(); }
      document.body.appendChild(host);

      if (visitorToken) loadMissed().then(connect);
      setTimeout(function () { if (!isOpen()) bubble.classList.add('on'); }, 2500);
      setTimeout(function () { bubble.classList.remove('on'); }, 9000);
    })
    .catch(function (err) { console.warn('Synexa Desk widget:', err.message); });
})();
