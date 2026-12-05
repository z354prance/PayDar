// A fake SimpleFIN Bridge for tests, with made-up accounts. node tests/mock-simplefin.js  (port 8098)
const http = require('http');
const day = n => Math.floor((Date.now() - n * 864e5) / 1000);
let claimed = false;
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/claim/demo') {
    if (claimed) { res.writeHead(403); return res.end('used'); }
    claimed = true; res.writeHead(200); return res.end('http://demo:secret@localhost:8098/simplefin');
  }
  if (req.url.startsWith('/simplefin/accounts')) {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('demo:secret').toString('base64')) { res.writeHead(403); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ errlist: [], connections: [{ conn_id: 'c1', name: 'Sample Bank' }], accounts: [
      { id: 'A1', name: 'Checking', conn_id: 'c1', currency: 'USD', balance: '480.25', 'balance-date': day(0), transactions: [
        { id: 't1', posted: day(1), amount: '-12.40', description: 'SQ *CORNER GROCERY #4411' },
        { id: 't2', posted: day(2), amount: '-4.85', description: 'COFFEE SPOT 2231' },
        { id: 't3', posted: day(0), amount: '-65.00', description: 'SAMPLE WIRELESS AUTOPAY' },
        { id: 't4', posted: day(3), amount: '-35.00', description: 'PAYMENT TO SAMPLE CARD' },
        { id: 't5', posted: day(1), amount: '-23.17', description: 'GAS STATION 88' },
        { id: 'tp', posted: 0, amount: '-9.99', description: 'PENDING THING', pending: true } ] },
      { id: 'A2', name: 'Sample Card', conn_id: 'c1', currency: 'USD', balance: '-215.00', 'balance-date': day(0), transactions: [
        { id: 'c1t', posted: day(3), amount: '35.00', description: 'PAYMENT THANK YOU' },
        { id: 'c2t', posted: day(4), amount: '-18.50', description: 'BOOKSTORE' } ] } ] }));
  }
  res.writeHead(404); res.end();
}).listen(8098);
