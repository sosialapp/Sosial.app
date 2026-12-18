// TikTok API for Business requires the registered redirect URL to end in a
// slash, so the consent returns here and Next.js hands the request to the
// shared OAuth callback handler.
export { GET } from '../callback/route';
