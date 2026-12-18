import { OutgoingMessage } from '../channel.types';

export type OutgoingFile = NonNullable<OutgoingMessage['attachments']>[number];

/** What kind of file it is, the way the channels ask for it */
export function fileKind(contentType: string): 'image' | 'video' | 'audio' | 'document' {
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  if (contentType.startsWith('audio/')) return 'audio';
  return 'document';
}

/** For a channel that can't carry these files: the text, then a link to each one */
export function textWithLinks(text: string, files: OutgoingFile[]) {
  return [text, ...files.map((f) => `📎 ${f.name}: ${f.url}`)].filter(Boolean).join('\n');
}
