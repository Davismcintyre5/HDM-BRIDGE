const router = require('express').Router();
const { getDeveloperDocs } = require('../../controllers/client/developerController');

router.get('/', getDeveloperDocs);

module.exports = router;
