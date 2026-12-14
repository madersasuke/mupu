'use strict';
const fs=require('node:fs');
const path=require('node:path');
const esbuild=require(require.resolve('esbuild',{paths:[path.join(__dirname,'../server')]}));
const destination=process.argv[2];
if(!destination||!path.isAbsolute(destination))throw Error('Supply an absolute output path for bgm-engine.cjs.');
fs.mkdirSync(path.dirname(destination),{recursive:true});
const extensions=['','.cjs','.mjs','.ts','.js','.json'];
esbuild.build({
  stdin:{contents:fs.readFileSync(path.join(__dirname,'bgm.cjs'),'utf8'),resolveDir:__dirname,sourcefile:'bgm.cjs',loader:'js'},
  outfile:destination,bundle:true,platform:'node',format:'cjs',target:'node24',logLevel:'info',legalComments:'none',
  plugins:[{name:'local-mupu-bgm',setup(build){
    build.onResolve({filter:/^\./},args=>{
      const base=path.resolve(args.importer?path.dirname(args.importer):args.resolveDir,args.path);
      const resolved=extensions.map(ext=>base+ext).find(file=>fs.existsSync(file)&&fs.statSync(file).isFile());
      return resolved?{path:resolved,namespace:'mupu-bgm'}:{errors:[{text:`Missing local music source: ${args.path}`} ]};
    });
    build.onLoad({filter:/.*/,namespace:'mupu-bgm'},args=>({contents:fs.readFileSync(args.path,'utf8'),resolveDir:path.dirname(args.path),loader:args.path.endsWith('.ts')?'ts':args.path.endsWith('.json')?'json':'js'}));
  }}],
}).catch(()=>{process.exitCode=1});
