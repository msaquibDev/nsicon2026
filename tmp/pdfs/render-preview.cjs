const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const { createInvitationPdf } = require('./build/invitation-pdf.js');
for (const line of fs.readFileSync(path.join(process.cwd(), '.env'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
}
(async () => {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const record = await client.db().collection('nsicon_invitations').find({ name: { $exists: true }, qr_code: { $exists: true } }).sort({ created_at: 1 }).project({ name: 1, qr_code: 1 }).limit(1).next();
    if (!record) throw new Error('No registered invitee was available for the visual preview.');
    const base = process.env.NEXTAUTH_URL || 'http://localhost:3000';
    const qrData = new URL(`/scan?code=${encodeURIComponent(record.qr_code)}`, base).toString();
    const pdf = await createInvitationPdf(record.name, qrData, ['banquet', 'gala', 'inaugural']);
    fs.writeFileSync(path.join(process.cwd(), 'tmp', 'pdfs', 'Invitation_Test.pdf'), pdf);
    fs.writeFileSync(path.join(process.cwd(), 'tmp', 'pdfs', 'preview-meta.json'), JSON.stringify({ name: record.name, code: record.qr_code }));
    process.stdout.write('Generated a 3-page visual preview from an existing registration.\n');
  } finally { await client.close(); }
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
