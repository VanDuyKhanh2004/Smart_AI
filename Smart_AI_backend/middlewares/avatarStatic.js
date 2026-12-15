const express = require('express');
const path = require('path');

const AVATAR_DIRECTORY = path.join(__dirname, '..', 'uploads', 'avatars');

// Only real image extensions may be served. Anything else (including legacy
// .html/.js/.svg files uploaded before the C-01 fix) gets a 404, which closes
// the stored-XSS path even for files already on disk.
const ALLOWED_AVATAR_EXTENSION = /\.(?:jpe?g|png|webp)$/i;

const AVATAR_STATIC_HEADERS = {
  'Content-Disposition': 'attachment',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * Build the static handler for uploaded avatars.
 *
 * @param {{directory?: string}} [options]
 * @returns {import('express').RequestHandler}
 */
function createAvatarStatic({ directory = AVATAR_DIRECTORY } = {}) {
  const serve = express.static(directory, {
    // Dotfiles are never served. With 'ignore' the request falls through to the
    // app 404 handler, so a dotfile's existence is not disclosed (unlike 403).
    dotfiles: 'ignore',
    // Deliberate: after the extension guard only image paths reach here, and
    // the app 404 handler is the only thing mounted after this point.
    fallthrough: true,
    setHeaders: (res) => {
      for (const [name, value] of Object.entries(AVATAR_STATIC_HEADERS)) {
        res.setHeader(name, value);
      }
    },
  });

  return function avatarStatic(req, res, next) {
    if (!ALLOWED_AVATAR_EXTENSION.test(req.path)) {
      return res.status(404).json({
        success: false,
        message: 'Not found',
      });
    }
    return serve(req, res, next);
  };
}

const avatarStatic = createAvatarStatic();
avatarStatic.createAvatarStatic = createAvatarStatic;
avatarStatic.ALLOWED_AVATAR_EXTENSION = ALLOWED_AVATAR_EXTENSION;

module.exports = avatarStatic;
