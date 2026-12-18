import { env } from '../../config/env';
import { callApi } from '../channels/adapters/call-api';

// The calls that change a comment on Instagram or Facebook (Meta Graph API), with the page's access token.
// Instagram and Facebook name some things differently; that's all this file hides.

type Platform = 'instagram' | 'facebook';
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** A public reply under the comment → the reply's id on the platform */
export async function replyToComment(platform: Platform, commentId: string, text: string, token: string) {
  const edge = platform === 'instagram' ? 'replies' : 'comments';
  const answer = await callApi<{ id?: string }>(`${env.metaGraphUrl}/${commentId}/${edge}`, { method: 'POST', headers: auth(token), json: { message: text } });
  return answer.id;
}

/** Hide (or show again) a comment: only the commenter and their friends still see a hidden one */
export async function setCommentHidden(platform: Platform, commentId: string, hidden: boolean, token: string) {
  const body = platform === 'instagram' ? { hide: hidden } : { is_hidden: hidden };
  await callApi(`${env.metaGraphUrl}/${commentId}`, { method: 'POST', headers: auth(token), json: body });
}

/** Delete it from the post (this can't be undone on the platform) */
export async function deleteComment(commentId: string, token: string) {
  await callApi(`${env.metaGraphUrl}/${commentId}`, { method: 'DELETE', headers: auth(token) });
}
