import { createClient } from '@supabase/supabase-js';

const KEEP = Number(process.env.RETENTION_MINUTES || 120);
const CODE = /^[A-Z0-9_-]{2,20}$/;
const ID = /^\d+_[A-Za-z0-9_-]+$/;
const must = ({ data, error }) => { if (error) throw error; return data; };
const parse = id => {
  const i = id.indexOf('_');
  return { id, time: Number(id.slice(0, i)), name: Buffer.from(id.slice(i + 1), 'base64url').toString() };
};

async function files(store, code) {
  const all = must(await store.list(code, { limit: 1000 })).filter(f => ID.test(f.name)).map(f => ({ ...parse(f.name), size: f.metadata?.size }));
  const limit = Date.now() - KEEP * 60000;
  const old = all.filter(f => f.time < limit);
  if (old.length) must(await store.remove(old.flatMap(f => [`${code}/${f.id}`, `${code}/thumbs/${f.id}`])));
  return all.filter(f => f.time >= limit);
}

export default async function handler(req, res) {
  try {
    const store = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY).storage.from('cloud');
    const q = req.method === 'POST' ? req.body : req.query;
    const code = String(q.code || '').trim().toUpperCase();
    res.setHeader('Cache-Control', 'no-store');

    if (q.op === 'folders') {
      const dirs = must(await store.list('', { limit: 1000 })).filter(d => CODE.test(d.name));
      const out = await Promise.all(dirs.map(async d => ({ code: d.name, count: (await files(store, d.name)).length })));
      return res.json({ keep: KEEP, folders: out.filter(f => f.count) });
    }
    if (!CODE.test(code)) return res.status(400).json({ error: 'Mã nhân viên gồm 2-20 chữ hoặc số.' });

    if (q.op === 'list') {
      const list = await files(store, code);
      const thumbs = list.length ? must(await store.createSignedUrls(list.map(f => `${code}/thumbs/${f.id}`), 600)) : [];
      return res.json({ files: list.map((f, i) => ({ ...f, thumb: thumbs[i]?.signedUrl })) });
    }
    if (req.method === 'POST' && q.op === 'upload') {
      await files(store, code);
      const id = `${Date.now()}_${Buffer.from(String(q.name || 'file').slice(-80)).toString('base64url')}`;
      const file = must(await store.createSignedUploadUrl(`${code}/${id}`));
      const thumb = must(await store.createSignedUploadUrl(`${code}/thumbs/${id}`));
      return res.json({ file: file.signedUrl, thumb: thumb.signedUrl });
    }
    if (req.method === 'POST' && q.op === 'download') {
      if (String(q.password || '').trim().toUpperCase() !== code) return res.status(401).json({ error: 'Sai mã nhân viên.' });
      const f = (await files(store, code)).find(f => f.id === q.id);
      if (!f) return res.status(404).json({ error: 'File đã hết hạn.' });
      const data = must(await store.createSignedUrl(`${code}/${f.id}`, 60, { download: f.name }));
      return res.json({ url: data.signedUrl });
    }
    if (req.method === 'POST' && q.op === 'delete') {
      if (String(q.password || '').trim().toUpperCase() !== code) return res.status(401).json({ error: 'Sai mã nhân viên.' });
      if (!ID.test(q.id)) return res.status(400).json({ error: 'File không hợp lệ.' });
      must(await store.remove([`${code}/${q.id}`, `${code}/thumbs/${q.id}`]));
      return res.json({ ok: true });
    }
    res.status(400).json({ error: 'Yêu cầu không hợp lệ.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Máy chủ lỗi. Kiểm tra cấu hình Supabase.' });
  }
}
