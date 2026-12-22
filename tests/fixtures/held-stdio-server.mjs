// Test server ignores stdin EOF; its kill boundary is fault-injected in the test.
import {createInterface} from 'node:readline';
const lines=createInterface({input:process.stdin});
lines.on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n');});
setInterval(()=>{},1000);
