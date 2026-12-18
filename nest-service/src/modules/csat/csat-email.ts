const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The text for chats without HTML (WhatsApp, Telegram, SMS, the website widget…) */
export const surveyText = (intro: string, link: string) => `${intro}\n⭐⭐⭐⭐⭐\n${link}`;

/** The email: five stars, each one a link. Clicking a star opens the survey with that rating already saved. */
export function surveyEmailHtml(intro: string, link: string) {
  const stars = [1, 2, 3, 4, 5]
    .map((n) => `<a href="${escape(link)}?rating=${n}" title="${n} star${n > 1 ? 's' : ''}" style="text-decoration:none;color:#f5a623;font-size:34px;padding:0 3px">★</a>`)
    .join('');
  return `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#1b1f24">
  <p style="font-size:15px;line-height:1.5">${escape(intro)}</p>
  <p style="margin:18px 0">${stars}</p>
  <p style="font-size:12px;color:#5d6672">Click a star to rate us. Or open this link: <a href="${escape(link)}">${escape(link)}</a></p>
</div>`;
}
