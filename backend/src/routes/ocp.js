const express = require('express');
const { authRequired } = require('../middleware/auth');
const ocpHealth = require('../services/ocpHealth');

const router = express.Router();
router.use(authRequired);

router.get('/health', async (req, res) => {
  try {
    res.json(await ocpHealth.clusterSummary(req.query.namespace));
  } catch (err) {
    res.status(502).json({
      error: err.message || 'Could not read OpenShift health',
      clusters: [],
      overall: null,
      namespaces: [],
    });
  }
});

module.exports = router;
