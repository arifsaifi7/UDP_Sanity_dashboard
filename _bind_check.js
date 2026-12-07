const clearance = require('./backend/src/services/clearance');
const sql = `select DUNNING_PROFILE_ID
from UDP_USER.service_details@UDP_PROD
where rowid in (select max(rowid) keep (dense rank first order by LAST_UPDATED_DATE desc)
from UDP_USER.service_details@UDP_PROD where SERVICE_ID in (:account) group by SERVICE_ID )`;
const names = clearance.sqlBindNames(sql);
const quoted = clearance.sqlBindNames("where SERVICE_ID in ('9810527768') and note = ':account'");
const both = clearance.sqlBindNames("where :account = 1 -- :hidden\n and :dpd = 2");
const binds = {};
clearance.applyRunInputs(sql, { account: '9810527768' }, binds, null, 'SELECT');
let failed = 0;
if (names.join(',') !== 'account') {
  console.log('FAIL names', names);
  failed++;
}
if (quoted.length) {
  console.log('FAIL quoted', quoted);
  failed++;
}
if (both.join(',') !== 'account,dpd') {
  console.log('FAIL both', both);
  failed++;
}
if (binds.account !== '9810527768') {
  console.log('FAIL bind', binds);
  failed++;
}
try {
  clearance.applyRunInputs(sql, {}, {}, null, 'SELECT');
  console.log('FAIL missing did not throw');
  failed++;
} catch (err) {
  if (!/Enter a value for :account/.test(err.message)) {
    console.log('FAIL message', err.message);
    failed++;
  }
}
console.log(failed ? 'failed ' + failed : 'checks ok');
process.exit(failed ? 1 : 0);
