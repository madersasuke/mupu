'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {inputOf,prompt,render,dynamicDirectives}=require('../src/suno-style-prompt.cjs');
const source=()=>({version:1,mode:'arrange-draft',duration:640,bpm:101,meter:'4/4',tonality:'D minor',
  identity:'Dark cinematic action, coherent ensemble',brief:'低音持续，弓弦逐步接替电吉他，末段保留危险与未解感。'.repeat(100),userDirection:'保留张力，不要欢快。'.repeat(100),
  instruments:['Distorted electric guitar','Bowed strings','Synth bass','Hybrid percussion'],moods:['Controlled mounting pressure'],avoid:['Celebratory major-key fanfares'],
  cues:Array.from({length:64},(_,i)=>({start:i*10,end:(i+1)*10,energy:i%2?80:30,emotion:'张力与留白交替',description:'分组重音，短促休止后由弓弦承接长音。'.repeat(80)}))});
const result=input=>({style:'Dark, restrained sci-fi action; retain the recurring minor-colored motif.',harmonyRhythm:'Low pedals and chromatic suspensions, with alternating spaces and grouped accents.',
  instrumentRoles:input.instruments.map(instrument=>({instrument,name:instrument,performance:`${instrument} has a complementary melodic or supporting role, sharing the same phrasing and tonal palette.`})),
  sections:input.cues.map(cue=>({start:cue.start,end:cue.end,music:`Retain the theme through contrasting articulation and grouped accents at intensity ${cue.energy}. ${'Develop the answering bowed phrase over a restrained pedal and leave the transition connected. '.repeat(3)}`})),
  ending:'Resolve the musical phrase within the picture; retain dark resonance rather than victory.',exclusions:'Celebratory major-key fanfares and unrelated solos.'});
test('complete Suno style keeps every section and instrument beyond former 950 and 8000 character caps',()=>{
  const original=source(),input=inputOf(original);assert.deepEqual(input,original);
  const text=render(result(input),input);assert.ok(text.length>8000);assert.ok(prompt(input).length>32767);
  for(const cue of input.cues)assert.ok(text.includes(`${cue.start}-${cue.end}s:`));
  for(const instrument of input.instruments)assert.ok(text.includes(instrument));
  assert.ok(text.endsWith('Avoid: Celebratory major-key fanfares and unrelated solos.'));
  assert.ok(text.includes('Ending by 640s:'));
  assert.ok(prompt(input).includes(input.brief));assert.ok(prompt(input).includes(input.userDirection));
});
test('incomplete sections or instruments fail before paid generation instead of silently losing intent',()=>{
  const input=inputOf(source()),complete=result(input);
  assert.throws(()=>render({...complete,sections:complete.sections.slice(0,-1)},input),/INCOMPLETE/);
  assert.throws(()=>render({...complete,instrumentRoles:complete.instrumentRoles.slice(0,-1)},input),/INCOMPLETE/);
  assert.throws(()=>render({...complete,sections:complete.sections.map((cue,i)=>i?cue:{...cue,end:9})},input),/TIMELINE/);
  assert.throws(()=>render({...complete,style:'[Verse] sing this'},input),/INVALID/);
  assert.throws(()=>render({...complete,style:'低沉弦乐配乐'},input),/ENGLISH/);
  for(const bad of [{duration:NaN},{bpm:0},{cues:[]},{cues:source().cues.map((c,i)=>i?c:{...c,start:1})}])assert.equal(inputOf({...source(),...bad}),null);
  assert.ok(inputOf({...source(),brief:''}),'An optional manual brief must not block automatic musical authoring');
});
test('Chinese source instrument identifiers are translated for the actual English style field',()=>{
  const input=inputOf({...source(),instruments:['二胡']});
  const value=result(input);value.instrumentRoles=[{instrument:'二胡',name:'Erhu',performance:'Expressive low-register bowed phrases answering the shared theme.'}];
  const style=render(value,input);assert.match(style,/Erhu/);assert.doesNotMatch(style,/二胡/);
});
test('English timeline preserves middle launch, strong contrasts and no early fadeout',()=>{
  const input=inputOf({...source(),duration:65,cues:[{start:0,end:31,energy:30,emotion:'内敛',description:'低谷'},
    {start:31,end:52,energy:80,emotion:'觉醒',description:'起跳'}, {start:52,end:65,energy:96,emotion:'爆发',description:'高潮'}]});
  const style=render(result(input),input);
  assert.match(style,/At 31s, launch a clearly audible rise/);
  assert.match(style,/relative intensity 30\/100/);
  assert.match(style,/No early fadeout:.*63s/);
  assert.doesNotMatch(dynamicDirectives({...input,cues:[{start:0,end:65,energy:20}]}),/No early fadeout/);
});
test('explicit final strike keeps its64.28s position and tail to65.033s instead of an automatic63.03s cadence',()=>{
  const input=inputOf({...source(),duration:65.033333,cues:[{start:0,end:52,energy:40,emotion:'蓄势',description:'保持连贯'},
    {start:52,end:65.033333,energy:96,emotion:'爆发',description:'高潮'}]});
  const value=result(input);value.ending='Final orchestral strike at64.28s, then a short natural hall decay to65.033333s.';
  const style=render(value,input);
  assert.match(style,/Final orchestral strike at64\.28s/);
  assert.match(style,/natural hall decay to65\.033333s/);
  assert.match(style,/through the explicitly timed final gesture/);
  assert.doesNotMatch(style,/until approximately 63\.03s/);
  const retry=prompt({...input,retryReason:'ending'});
  assert.doesNotMatch(retry,/well before/);
  assert.match(retry,/land the final cadence at its planned time/);
});
test('late picture accents and timed final section override a generic tail without new schema fields',()=>{
  const raw={...source(),duration:65.033333,cues:[{start:0,end:52,energy:40,emotion:'蓄势',description:''},
    {start:52,end:65.033333,energy:96,emotion:'爆发',description:''}],hitPoints:[31,52,64.28]};
  const input=inputOf(raw),style=render(result(input),input);
  assert.match(style,/picture accent at 64\.28s/);
  assert.match(style,/do not begin terminal decay before 64\.28s/);
  assert.doesNotMatch(style,/until approximately 63\.03s/);
  const noHits=inputOf({...raw,hitPoints:[]}),value=result(noHits);
  value.sections.at(-1).music='Keep developing the melody until the final orchestral strike at64.28s; leave only a short tail.';
  assert.doesNotMatch(render(value,noHits),/until approximately 63\.03s/);
  const configured=inputOf({...raw,hitPoints:[],userDirection:'最后重音在64.28秒，余音到65.033333秒。'});
  assert.doesNotMatch(render(result(configured),configured),/until approximately 63\.03s/);
});
test('measured source dynamics and all picture accents survive normalization and reach English authoring',()=>{
  const raw={...source(),intensity:75,hitPoints:Array.from({length:600},(_,i)=>i+.25),
    sourceDynamics:{intervalSeconds:.25,points:Array.from({length:2500},(_,i)=>({time:i*.25,energy:i%100/100}))}};
  const input=inputOf(raw);assert.deepEqual(input,raw);
  assert.ok(prompt(input).includes(JSON.stringify(raw.sourceDynamics)));
  assert.ok(prompt(input).includes(JSON.stringify(raw.hitPoints)));
  assert.equal(inputOf({...raw,hitPoints:[-1]}),null);
  assert.equal(inputOf({...raw,sourceDynamics:{...raw.sourceDynamics,points:[{time:0,energy:2}]}}),null);
});

test('a single Suno score can change tempo on picture cues without a conflicting fixed tempo',()=>{
  const base=source();
  const input=inputOf({...base,mode:'text',duration:85,bpm:96,cues:base.cues.slice(0,3).map((cue,i)=>({
    ...cue,start:[0,43,72][i],end:[43,72,85][i]
  }))});
  const value=result(input);
  assert.match(render(value,input),/Tempo and meter: 96 BPM, 4\/4/);
  value.sections.forEach((cue,i)=>{cue.music=['66 BPM. Legato memory.','104 BPM. Ease into the traveling motif.','68 BPM. Broaden the cadence.'][i];});
  const text=render(value,input);
  assert.match(text,/Opening pulse: 66 BPM/);
  assert.doesNotMatch(text,/Tempo and meter:|96 BPM/);
  assert.match(text,/0-43s:.*66 BPM[\s\S]*43-72s:.*104 BPM[\s\S]*72-85s:.*68 BPM/);
});

test('variable tempo text keeps the full seven-cue plan within the Suno text budget',()=>{
  const base=source(),times=[0,11,43,71.9,97,114,141,144.87],energies=[77,29,66,35,52,88,70];
  const input=inputOf({...base,mode:'text',duration:times.at(-1),bpm:120,instruments:['Strings','Harp'],
    cues:energies.map((energy,i)=>({...base.cues[i],start:times[i],end:times[i+1],energy}))});
  const song=result(input);
  song.sections.forEach((s,i)=>{s.music=`${[120,66,104,68,78,124,124][i]} BPM. Carry the theme through the entrance of section ${i+1} in the ensemble.`;});
  song.ending='Last accent at 141s, then let it ring.';
  const rendered=render(song,input);
  assert.ok(rendered.length<=2000,rendered.length+' characters');
  for(const s of song.sections)assert.ok(rendered.includes(s.music));
  assert.ok(rendered.includes(song.ending));
  assert.match(rendered,/43-71\.9s:.*Begin the rise here.*104 BPM/);
  assert.match(rendered,/71\.9-97s:.*Ease percussion out.*68 BPM/);
});
