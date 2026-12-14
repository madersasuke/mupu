const {test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),{once}=require('node:events');
const {handleApi}=require('../dist/api.cjs');
test('sound APIs reject foreign and missing POST origins without invoking analysis',async()=>{
  let origin;const server=createServer(async(req,res)=>{if(!await handleApi(req,res,origin)){res.writeHead(404);res.end();}});server.listen(0,'127.0.0.1');await once(server,'listening');origin='http://127.0.0.1:'+server.address().port;
  try{
    for(const route of ['library/scan','library/folder','search','plan'])for(const headers of [{'Content-Type':'application/json'},{'Content-Type':'application/json',Origin:'https://example.com'},{'Content-Type':'application/json',Origin:origin,'Sec-Fetch-Site':'cross-site'}]){
      const response=await fetch(origin+'/api/sound-effects/'+route,{method:'POST',headers,body:'{}'});assert.equal(response.status,403);assert.equal((await response.json()).code,'ORIGIN_REJECTED');
    }
    assert.equal((await fetch(origin+'/api/sound-effects/search',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{"eventId":"unknown"}'})).status,400);
    assert.equal((await fetch(origin+'/api/sound-effects/plan',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{}'})).status,400);
    assert.equal((await fetch(origin+'/api/sound-effects/assets/aaaaaaaaaaaaaaaaaaaaaaaa')).status,404);
    assert.equal((await fetch(origin+'/api/sound-effects/search',{headers:{Origin:origin}})).status,405);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
