const express = require('express');
const { db } = require('../db/store');
const { authRequired } = require('../middleware/auth');
const { buildExecutivePpt } = require('../services/billFeedDeck');

const router = express.Router();
router.use(authRequired);

router.get('/executive.pptx', async (req, res) => {
  try {
    const conn = db.prepare('SELECT * FROM db_connections WHERE is_active = 1 LIMIT 1').get();
    if (!conn) return res.status(400).json({ error: 'Select a database first' });
    const deck = await buildExecutivePpt(conn);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${deck.filename}"`);
    res.send(Buffer.from(deck.buffer));
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ error: err.message || 'Could not prepare the executive PPT' });
  }
});

module.exports = router;
