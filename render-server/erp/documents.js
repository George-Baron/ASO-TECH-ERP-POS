// Shared document storage: attachments on any record, with the same company and branch rules as everything else.
import crypto from 'node:crypto';
import { WmsError } from '../wms/errors.js';
const MAX = 5 * 1024 * 1024;
const TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', csv: 'text/csv', txt: 'text/plain', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const MAGIC = { pdf: [0x25, 0x50, 0x44, 0x46], png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], jpeg: [0xff, 0xd8, 0xff], xlsx: [0x50, 0x4b], docx: [0x50, 0x4b] };
const RESTRICTED = ['hr', 'payroll'];            // only administrators (and the uploader) may read these
const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));

export function makeDocuments(pool, audit) {
  const q = (s, p) => pool.query(s, p);
  const scope = (user, d) => {
    if (d.company_id !== user.company) return false;
    if (user.branch && user.branch !== 'ALL' && d.branch_id && d.branch_id !== user.branch) return false;
    if (RESTRICTED.includes(d.module) && user.role !== 'admin' && d.uploaded_by !== user.id) return false;
    return true;
  };
  async function upload(ctx, b) {
    const user = ctx.user; const module = text(b.module, 40).toLowerCase(), entity = text(b.entity, 60), record = text(b.record, 120);
    if (!module || !entity || !record) throw E('ERP_BAD_INPUT', 'module, entity and record are required', 422);
    if (RESTRICTED.includes(module) && user.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only an administrator can attach files to HR or payroll records', 403);
    const name = text(b.filename, 200).replace(/[\\/\0\r\n"<>|:*?]/g, '_').replace(/^\.+/, '');
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (!name || !TYPES[ext]) throw E('ERP_BAD_FILE', 'This file type is not allowed. Use: ' + Object.keys(TYPES).join(', '), 422);
    let buf; try { buf = Buffer.from(String(b.data_base64 || ''), 'base64'); } catch { buf = Buffer.alloc(0); }
    if (!buf.length) throw E('ERP_BAD_FILE', 'The file is empty', 422);
    if (buf.length > MAX) throw E('ERP_FILE_TOO_LARGE', 'Files can be at most 5 MB', 413);
    const mg = MAGIC[ext]; if (mg && !mg.every((x, i) => buf[i] === x)) throw E('ERP_BAD_FILE', 'The file content does not match its type', 422);
    const branch = b.branch || (user.branch && user.branch !== 'ALL' ? user.branch : null);
    if (user.branch && user.branch !== 'ALL' && branch !== user.branch) throw E('ERP_FORBIDDEN', 'You can only attach files for your own branch', 403);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const { rows } = await q('insert into erp_document(company_id,branch_id,module,entity,record_id,filename,content_type,size_bytes,sha256,data,uploaded_by,uploaded_by_name) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id, filename, size_bytes, sha256, created_at',
      [user.company, branch, module, entity, record, name, TYPES[ext], buf.length, sha, buf, user.id, user.name || null]);
    await audit(ctx, { module: 'documents', entity: 'document', record: rows[0].id, action: 'upload', after: { module, entity, record, filename: name, size: buf.length, sha256: sha }, branch });
    return { document: rows[0] };
  }
  async function list(user, p) {
    const module = text(p.module, 40).toLowerCase();
    if (RESTRICTED.includes(module) && user.role !== 'admin') return { rows: [] };
    const { rows } = await q(`select id, module, entity, record_id, branch_id, company_id, filename, content_type, size_bytes, sha256, uploaded_by, uploaded_by_name, created_at from erp_document where company_id = $1 and module = $2 and entity = $3 and record_id = $4 and deleted_at is null order by created_at desc`, [user.company, module, text(p.entity, 60), text(p.record, 120)]);
    return { rows: rows.filter((d) => scope(user, d)).map(({ company_id, ...d }) => d) };   // eslint-disable-line no-unused-vars
  }
  async function download(ctx, id) {
    const { rows } = await q('select * from erp_document where id::text = $1 and deleted_at is null', [id]);
    const d = rows[0]; if (!d || !scope(ctx.user, d)) throw E('ERP_NOT_FOUND', 'Document not found', 404);
    if (RESTRICTED.includes(d.module)) await audit(ctx, { module: 'documents', entity: 'document', record: d.id, action: 'download', branch: d.branch_id });
    return d;
  }
  async function remove(ctx, id) {
    const { rows } = await q('select * from erp_document where id::text = $1 and deleted_at is null', [id]);
    const d = rows[0]; if (!d || !scope(ctx.user, d)) throw E('ERP_NOT_FOUND', 'Document not found', 404);
    if (d.uploaded_by !== ctx.user.id && ctx.user.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only the uploader or an administrator can remove a document', 403);
    await q('update erp_document set deleted_at = now(), deleted_by = $2 where id = $1', [d.id, ctx.user.id]);       // kept in the table, hidden from lists
    await audit(ctx, { module: 'documents', entity: 'document', record: d.id, action: 'delete', before: { filename: d.filename, sha256: d.sha256 }, branch: d.branch_id });
    return { ok: true };
  }
  return { upload, list, download, remove };
}
