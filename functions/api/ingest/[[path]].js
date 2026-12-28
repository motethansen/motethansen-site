/** /api/ingest/* -> the articles service (bearer-token push of Substack posts from the sync job). */
export const onRequest = ({ request, env }) => env.ARTICLES.fetch(request);
