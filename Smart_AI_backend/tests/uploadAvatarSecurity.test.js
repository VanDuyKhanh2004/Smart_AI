process.env.LOG_LEVEL = 'silent';

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');

const { uploadAvatar } = require('../middlewares/uploadMiddleware');
const { createAvatarStatic } = require('../middlewares/avatarStatic');

const USER_ID = '507f191e810c19729de860ea';
const AVATAR_DIR = path.join(__dirname, '..', 'uploads', 'avatars');

function pngBytes(size = 128) {
  const buffer = Buffer.alloc(size, 0x00);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  return buffer;
}

function jpegBytes(size = 128) {
  const buffer = Buffer.alloc(size, 0x00);
  buffer[0] = 0xff;
  buffer[1] = 0xd8;
  buffer[2] = 0xff;
  return buffer;
}

function webpBytes(size = 128) {
  const buffer = Buffer.alloc(size, 0x00);
  buffer.write('RIFF', 0, 'ascii');
  buffer.write('WEBP', 8, 'ascii');
  return buffer;
}

function gifBytes(size = 64) {
  const buffer = Buffer.alloc(size, 0x00);
  Buffer.from('GIF89a', 'ascii').copy(buffer, 0);
  return buffer;
}

function buildUploadApp() {
  const app = express();
  app.use((req, res, next) => {
    req.user = { _id: USER_ID };
    next();
  });
  app.post('/upload', uploadAvatar, (req, res) => {
    res.status(200).json({
      success: true,
      file: req.file
        ? {
            filename: req.file.filename,
            path: req.file.path,
            mimetype: req.file.mimetype,
            size: req.file.size,
          }
        : null,
    });
  });
  return app;
}

function listAvatarFiles() {
  return new Set(fs.readdirSync(AVATAR_DIR));
}

function newAvatarFiles(baseline) {
  return [...listAvatarFiles()].filter((name) => !baseline.has(name));
}

describe('C-01 avatar upload hardening', () => {
  const app = buildUploadApp();
  let baseline;

  beforeEach(() => {
    baseline = listAvatarFiles();
  });

  afterEach(() => {
    for (const name of newAvatarFiles(baseline)) {
      fs.unlinkSync(path.join(AVATAR_DIR, name));
    }
  });

  it('stores a real PNG as .png even when the client names it avatar.html', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', pngBytes(), {
        filename: 'avatar.html',
        contentType: 'image/png',
      })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.file.filename).toMatch(/\.png$/);
    expect(res.body.file.filename).not.toMatch(/\.html$/i);
    // path.join uses "\" on Windows and "/" on Linux, so accept both.
    expect(res.body.file.path).toMatch(/uploads[\\/]avatars[\\/].+\.png$/);

    const storedPath = path.join(AVATAR_DIR, res.body.file.filename);
    expect(fs.existsSync(storedPath)).toBe(true);
    expect(fs.readFileSync(storedPath).equals(pngBytes())).toBe(true);
  });

  it('rejects JavaScript content disguised as image/png and writes nothing', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', Buffer.from('const stolen = document.cookie;'), {
        filename: 'avatar.png',
        contentType: 'image/png',
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('không khớp');
    expect(newAvatarFiles(baseline)).toHaveLength(0);
  });

  it('rejects HTML content disguised as image/jpeg and writes nothing', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', Buffer.from('<script>alert(1)</script>'), {
        filename: 'avatar.jpg',
        contentType: 'image/jpeg',
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(newAvatarFiles(baseline)).toHaveLength(0);
  });

  it('rejects PNG bytes when the declared MIME is image/jpeg (magic mismatch)', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', pngBytes(), {
        filename: 'avatar.jpg',
        contentType: 'image/jpeg',
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('không khớp');
    expect(newAvatarFiles(baseline)).toHaveLength(0);
  });

  it('stores a real JPEG as .jpg even when the client names it avatar.js', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', jpegBytes(), {
        filename: 'avatar.js',
        contentType: 'image/jpeg',
      })
      .expect(200);

    expect(res.body.file.filename).toMatch(/\.jpg$/);
    expect(res.body.file.filename).not.toMatch(/\.js$/i);
  });

  it('stores a real WebP as .webp even when the client names it avatar.svg', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', webpBytes(), {
        filename: 'avatar.svg',
        contentType: 'image/webp',
      })
      .expect(200);

    expect(res.body.file.filename).toMatch(/\.webp$/);
    expect(res.body.file.filename).not.toMatch(/\.svg$/i);
  });

  it('still rejects an unsupported declared MIME (real GIF as image/gif)', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', gifBytes(), {
        filename: 'avatar.gif',
        contentType: 'image/gif',
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('jpg, png, webp');
  });

  it('rejects real GIF content disguised as image/png', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('avatar', gifBytes(), {
        filename: 'avatar.png',
        contentType: 'image/png',
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('không khớp');
    expect(newAvatarFiles(baseline)).toHaveLength(0);
  });

  it('rejects a 10MB upload with the 2MB limit error instead of buffering it all', async () => {
    const big = Buffer.alloc(10 * 1024 * 1024, 0xff);
    pngBytes(8).copy(big, 0);

    const res = await request(app)
      .post('/upload')
      .attach('avatar', big, {
        filename: 'big.png',
        contentType: 'image/png',
      })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('2MB');
    expect(newAvatarFiles(baseline)).toHaveLength(0);
  }, 20000);
});

describe('C-01 avatar static guard', () => {
  let tempDir;
  let app;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-static-'));
    app = express();
    app.use('/uploads/avatars', createAvatarStatic({ directory: tempDir }));
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each(['evil.html', 'evil.js', 'evil.svg'])(
    'returns 404 for legacy %s even when the file exists on disk',
    async (name) => {
      fs.writeFileSync(path.join(tempDir, name), '<script>alert(1)</script>');

      const res = await request(app)
        .get(`/uploads/avatars/${name}`)
        .expect(404);

      expect(res.body.success).toBe(false);
    }
  );

  it('serves a valid .png with Content-Disposition: attachment and nosniff', async () => {
    const expected = pngBytes();
    fs.writeFileSync(path.join(tempDir, 'ok.png'), expected);

    const res = await request(app)
      .get('/uploads/avatars/ok.png')
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect(res.headers['content-disposition']).toBe('attachment');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(expected)).toBe(true);
  });

  it('returns 404 for a valid image extension that does not exist', async () => {
    await request(app).get('/uploads/avatars/missing.png').expect(404);
  });

  it('serves uppercase .PNG (extension allowlist is case-insensitive)', async () => {
    fs.writeFileSync(path.join(tempDir, 'UPPER.PNG'), pngBytes());
    await request(app).get('/uploads/avatars/UPPER.PNG').expect(200);
  });

  it('does not serve dotfiles', async () => {
    fs.writeFileSync(path.join(tempDir, '.hidden.png'), pngBytes());
    await request(app).get('/uploads/avatars/.hidden.png').expect(404);
  });

  it('returns 404 for the directory root instead of a listing', async () => {
    await request(app).get('/uploads/avatars/').expect(404);
  });
});
