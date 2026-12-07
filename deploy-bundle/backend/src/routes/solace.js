const express = require('express');
const { authRequired } = require('../middleware/auth');
const solace = require('../services/solace');

const router = express.Router();
router.use(authRequired);

router.get('/queues', async (req, res) => {
  try {
    const data = await solace.queueDirectory({ fresh: req.query.fresh === '1' });
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err.message || 'Could not read Solace queues' });
  }
});

module.exports = router;
