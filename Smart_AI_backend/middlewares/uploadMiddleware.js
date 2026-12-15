const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Ensure upload directory exists
const uploadDir = 'uploads/avatars';
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Only these MIME types are accepted. The extension written to disk is always
// derived from the detected magic bytes, never from the client-supplied name.
const IMAGE_TYPES = {
  'image/jpeg': {
    extension: '.jpg',
    signature: Buffer.from([0xff, 0xd8, 0xff]),
  },
  'image/png': {
    extension: '.png',
    signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/webp': { extension: '.webp', signature: null }, // RIFF....WEBP
};

const ALLOWED_IMAGE_TYPES = Object.keys(IMAGE_TYPES);

/**
 * Return true when the leading bytes of `buffer` match the signature of
 * `mimetype`. Same semantics as the product-image check, kept local so avatar
 * uploads do not depend on the Cloudinary service.
 *
 * @param {Buffer} buffer
 * @param {string} mimetype
 * @returns {boolean}
 */
function matchesMagicBytes(buffer, mimetype) {
  const type = IMAGE_TYPES[mimetype];
  if (!type || !Buffer.isBuffer(buffer)) return false;

  if (mimetype === 'image/webp') {
    if (buffer.length < 12) return false;
    return (
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    );
  }

  if (buffer.length < type.signature.length) return false;
  return buffer.subarray(0, type.signature.length).equals(type.signature);
}

/**
 * Detect an allowed image MIME from its magic bytes, or null when the content
 * is not a real JPEG/PNG/WebP.
 *
 * @param {Buffer} buffer
 * @returns {string|null}
 */
function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  return ALLOWED_IMAGE_TYPES.find((mimetype) => matchesMagicBytes(buffer, mimetype)) || null;
}

const fileFilter = (req, file, cb) => {
  const declared = String(file.mimetype || '').toLowerCase();
  if (ALLOWED_IMAGE_TYPES.includes(declared)) {
    cb(null, true);
  } else {
    cb(new Error('Chỉ chấp nhận file ảnh (jpg, png, webp)'), false);
  }
};

/**
 * Persist a validated avatar buffer. The extension is derived from the
 * detected magic bytes only, so a client cannot store .html/.js/.svg.
 *
 * @returns {{file: object}|{error: string}}
 */
function persistAvatar(req, file) {
  const declared = String(file.mimetype || '').toLowerCase();
  const detected = detectImageMime(file.buffer);

  if (!detected || detected !== declared) {
    return { error: 'Nội dung file không khớp với định dạng ảnh (jpg, png, webp)' };
  }

  const owner = req.user && req.user._id ? String(req.user._id) : 'avatar';
  const filename = `${owner}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${IMAGE_TYPES[detected].extension}`;
  const filePath = path.join(uploadDir, filename);

  try {
    fs.writeFileSync(filePath, file.buffer, { mode: 0o600, flag: 'wx' });
  } catch {
    return { error: 'Không thể lưu file ảnh' };
  }

  file.destination = uploadDir;
  file.filename = filename;
  file.path = filePath;
  file.size = file.buffer.length;
  return { file };
}

// ---------------------------------------------------------------------------
// Reusable image-upload factory.
//
// storage  : multer storage engine (diskStorage, memoryStorage, ...)
// fieldName: single file field to accept
// maxSizeBytes: per-file size limit
//
// Errors bypass the centralized error middleware and are emitted directly with
// a stable code so clients can branch on the failure type. Raw Multer/internal
// messages are never exposed verbatim.
// ---------------------------------------------------------------------------
function createImageUpload({ storage, fieldName, maxSizeBytes }) {
  const upload = multer({
    storage,
    fileFilter,
    limits: { fileSize: maxSizeBytes },
  });

  const handler = upload.single(fieldName);

  return (req, res, next) => {
    handler(req, res, (err) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            success: false,
            message: 'Kích thước file không được vượt quá giới hạn',
            code: 'IMAGE_FILE_TOO_LARGE',
          });
        }
        return res.status(400).json({
          success: false,
          message: 'File không hợp lệ. Chỉ chấp nhận ảnh (jpg, png, webp)',
          code: 'INVALID_IMAGE_FILE',
        });
      }
      next();
    });
  };
}

// Avatar middleware: memory storage, 2MB, magic-byte validation before the
// file is written. Memory storage guarantees a malicious upload never touches
// disk, even for a fraction of a second.
const uploadAvatar = (req, res, next) => {
  const upload = multer({
    storage: multer.memoryStorage(),
    fileFilter,
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB limit
  });

  const uploadAvatarFile = upload.single('avatar');

  uploadAvatarFile(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          success: false,
          message: 'Kích thước file không được vượt quá 2MB',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message,
      });
    } else if (err) {
      return res.status(400).json({
        success: false,
        message: err.message,
      });
    }

    if (!req.file) {
      return next();
    }

    const persisted = persistAvatar(req, req.file);
    if (persisted.error) {
      return res.status(400).json({
        success: false,
        message: persisted.error,
        code: 'INVALID_IMAGE_FILE',
      });
    }

    next();
  });
};

// Product image middleware (memory storage, single "image" field, 5MB).
const uploadProductImage = createImageUpload({
  storage: multer.memoryStorage(),
  fieldName: 'image',
  maxSizeBytes: 5 * 1024 * 1024,
});

// Backward-compatible default export: the avatar middleware is still callable.
uploadAvatar.createImageUpload = createImageUpload;
uploadAvatar.uploadAvatar = uploadAvatar;
uploadAvatar.uploadProductImage = uploadProductImage;

module.exports = uploadAvatar;
