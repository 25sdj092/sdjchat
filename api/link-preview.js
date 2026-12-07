const net = require('node:net');

module.exports = async function linkPreview(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  const raw = typeof req.query.url === 'string' ? req.query.url : '';
  if (!raw || raw.length > 2048) {
    return res.status(400).json({ error: 'invalid_url' });
  }

  let target;
  try {
    target = new URL(raw);
  } catch (_) {
    return res.status(400).json({ error: 'invalid_url' });
  }

  const host = target.hostname.toLowerCase();
  const blockedSuffixes = ['.localhost', '.local', '.internal', '.test', '.example', '.invalid'];
  if (
    (target.protocol !== 'http:' && target.protocol !== 'https:') ||
    target.username || target.password ||
    target.port ||
    !host || !host.includes('.') ||
    net.isIP(host) ||
    host === 'localhost' ||
    blockedSuffixes.some((suffix) => host.endsWith(suffix))
  ) {
    return res.status(400).json({ error: 'unsupported_url' });
  }

  target.hash = '';
  const api = new URL('https://api.microlink.io/');
  api.searchParams.set('url', target.href);
  api.searchParams.set('filter', 'title,description,image,url,logo,publisher');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const upstream = await fetch(api.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });

    if (!upstream.ok) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ error: 'preview_provider_error' });
    }

    const payload = await upstream.json();
    if (!payload || payload.status !== 'success' || !payload.data) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ error: 'preview_unavailable' });
    }

    const data = payload.data;
    let image = data.image && data.image.url ? String(data.image.url) : '';
    if (image) {
      try {
        const imageUrl = new URL(image);
        image = imageUrl.protocol === 'https:' || imageUrl.protocol === 'http:' ? imageUrl.href : '';
      } catch (_) {
        image = '';
      }
    }

    const result = {
      title: String(data.title || '').slice(0, 300),
      description: String(data.description || '').slice(0, 700),
      publisher: String(data.publisher || '').slice(0, 120),
      image
    };

    // The metadata is identical for every viewer of the same public URL.
    // Cache it at Vercel's CDN to avoid repeating the upstream request.
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).json(result);
  } catch (_) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'preview_unavailable' });
  } finally {
    clearTimeout(timeout);
  }
};
