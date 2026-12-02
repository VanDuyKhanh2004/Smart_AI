const express = require("express");
const { protect } = require("../middlewares/authMiddleware");
const { adminLimiter } = require("../middlewares/rateLimiters");
const { getRedisClient, getRedisStatus } = require("../configs/redis");

const router = express.Router();

// Temporary admin-protected diagnostic: verify the actual Redis eviction
// policy reported by the app's node-redis client. Intended for one-time use
// during the Render Free eviction-policy investigation; remove after diagnosis.
router.get(
  "/redis-eviction-policy",
  protect,
  adminLimiter,
  async (req, res) => {
    // Server-side admin authorization (trusted DB role, not client-controlled).
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({
        success: false,
        error: { code: "FORBIDDEN", message: "Forbidden" },
      });
    }

    const client = getRedisClient();
    if (!client) {
      return res.status(503).json({
        success: false,
        error: { code: "REDIS_UNAVAILABLE", message: "Redis client not initialized" },
      });
    }

    if (
      getRedisStatus() !== "connected" ||
      !client.isOpen ||
      client.isReady === false
    ) {
      return res.status(503).json({
        success: false,
        error: { code: "REDIS_NOT_READY", message: "Redis client is not ready" },
      });
    }

    try {
      // Bounded by socketTimeout (default 5000ms, configs/redis.js:18 & 62).
      const info = await client.info("memory");
      const line = (info || "")
        .split(/\r?\n/)
        .find((l) => l.startsWith("maxmemory_policy:"));

      if (!line) {
        return res.status(503).json({
          success: false,
          error: { code: "REDIS_POLICY_NOT_FOUND", message: "Redis eviction policy not reported" },
        });
      }

      const maxmemory_policy = line.split(":")[1].trim();

      return res.json({
        success: true,
        maxmemory_policy,
        source: "app-node-redis-client",
      });
    } catch (error) {
      // Do not log raw errors or sensitive connection information.
      return res.status(503).json({
        success: false,
        error: { code: "REDIS_ERROR", message: "Unable to read Redis memory info" },
      });
    }
  }
);

module.exports = router;
