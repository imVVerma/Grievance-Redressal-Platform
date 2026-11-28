// Attachment upload, EXIF/metadata stripping, and scoped serving tests.

import { allJars, createSubmission, ctx, get, login } from './lib/harness.mjs';

function makeJpegWithExif(secretText) {
  const soi = Buffer.from([0xff, 0xd8]);
  const exifPayload = Buffer.from(`Exif\0\0${secretText}`, 'ascii');
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(2 + exifPayload.length, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Len, exifPayload]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x11, 0x22]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app1, sos, eoi]);
}

function makePngWithText(secretText) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); // dummy CRC; parser checks length + type
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, crc]);
  };
  const ihdr = makeChunk('IHDR', Buffer.alloc(13));
  const text = makeChunk('tEXt', Buffer.from(`Author\0${secretText}`, 'ascii'));
  const idat = makeChunk('IDAT', Buffer.from([0x08, 0xd7, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = makeChunk('IEND', Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, text, idat, iend]);
}

async function uploadFiles(token, files) {
  const { base } = ctx();
  const form = new FormData();
  for (const { name, bytes, type } of files) {
    form.append('files', new Blob([bytes], { type }), name);
  }
  const res = await fetch(`${base}/submissions/token/${token}/attachments`, {
    method: 'POST',
    body: form,
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

export default async function run(t) {
  const { base } = ctx();
  const jars = await allJars();

  t.section('magic-byte validation & EXIF stripping');
  {
    const sub = await createSubmission({ visibility: 'public', title: 'Leaky tap' });

    const bad = await uploadFiles(sub.submission_token, [
      { name: 'fake.jpg', bytes: Buffer.from('<script>alert(1)</script>'), type: 'image/jpeg' },
    ]);
    t.ok('rejects non-image disguised as JPEG with 400', bad.status === 400, bad.status);

    const secret = 'GPS_SECRET_COORDS_28.5_77.2';
    const jpegRes = await uploadFiles(sub.submission_token, [
      { name: 'IMG_Vaibhav_Room12.jpg', bytes: makeJpegWithExif(secret), type: 'image/jpeg' },
      { name: 'note.png', bytes: makePngWithText(secret), type: 'image/png' },
    ]);
    t.ok('accepts valid JPEG and PNG (201)', jpegRes.status === 201, jpegRes.status);
    t.ok('returns 2 attachments', jpegRes.body?.attachments?.length === 2, jpegRes.body?.attachments?.length);

    const att0 = jpegRes.body.attachments[0];
    const att1 = jpegRes.body.attachments[1];

    const fetchedJpeg = await fetch(`${base}${att0.url}`);
    const fetchedJpegBuf = Buffer.from(await fetchedJpeg.arrayBuffer());
    t.ok('public attachment is readable (200)', fetchedJpeg.status === 200, fetchedJpeg.status);
    t.ok('EXIF secret is stripped from stored JPEG', !fetchedJpegBuf.includes(Buffer.from(secret)));

    const fetchedPng = await fetch(`${base}${att1.url}`);
    const fetchedPngBuf = Buffer.from(await fetchedPng.arrayBuffer());
    t.ok('tEXt secret is stripped from stored PNG', !fetchedPngBuf.includes(Buffer.from(secret)));
  }

  t.section('max 3 files per submission');
  {
    const sub = await createSubmission({ visibility: 'public', title: 'Broken window' });
    const img = { name: 'a.jpg', bytes: makeJpegWithExif('x'), type: 'image/jpeg' };
    const first = await uploadFiles(sub.submission_token, [img, img, img]);
    t.ok('3 images upload succeeds (201)', first.status === 201, first.status);
    const fourth = await uploadFiles(sub.submission_token, [img]);
    t.ok('4th image is rejected (400)', fourth.status === 400, fourth.status);
  }

  t.section('scoped access for private submission attachments');
  {
    const priv = await createSubmission({
      visibility: 'private',
      department_id: '1',
      title: 'Private room issue',
    });
    const up = await uploadFiles(priv.submission_token, [
      { name: 'room.jpg', bytes: makeJpegWithExif('x'), type: 'image/jpeg' },
    ]);
    t.ok('private submission attachment uploaded (201)', up.status === 201, up.status);
    const url = up.body.attachments[0].url;

    const messJar = await login('staff.mess@uni.edu', 'mess-staff-demo');

    const anonRes = await fetch(`${base}${url}`);
    t.ok('anonymous caller gets 404 on private attachment', anonRes.status === 404, anonRes.status);

    const messRes = await get(url, messJar);
    t.ok('other department gets 404 on private attachment', messRes.status === 404, messRes.status);

    const hostelRes = await get(url, jars.dept);
    t.ok('owning department gets 200 on private attachment', hostelRes.status === 200, hostelRes.status);

    const triageRes = await get(url, jars.triage);
    t.ok('triage gets 200 on private attachment', triageRes.status === 200, triageRes.status);

    const tokenRes = await fetch(`${base}${url}?token=${priv.submission_token}`);
    t.ok('token holder gets 200 on private attachment', tokenRes.status === 200, tokenRes.status);
  }
}
