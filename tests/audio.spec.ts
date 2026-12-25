import {test,expect,type Page} from '@playwright/test';
import {readFileSync,writeFileSync} from 'node:fs';

// Nobody can listen inside a test run, so every sound is rendered offline and
// checked as numbers. These tests prove the sounds are well formed and distinct;
// they say nothing about whether they are pleasant.
const MODULE='public/arena/audio.js';
const NAMES=['shot','impact','explosion','hit','kill','hurt','death','pickup','health','armor','reload_start',
  'reload_done','empty','switch','dash','shield','repair','levelup','upgrade','portal','respawn','ui_click',
  'ui_hover','match_end'];
const WEAPONS=['pulse','lobber','flame','rotary','flare','prism','seeker','cursor','scatter','rapid_flare',
  'rapid_lobber','healing_wave','energy_sniper','bug'];
const SEEDS=[1,2,3,4,5];

type Report={label:string;frames:number;length:number;audible:number;peak:number;rms:number;centroid:number;
  first:number;tail:number;finite:boolean;left:number;right:number;flat:number;offset:number};

declare global{interface Window{MorrowAudio:any;analyse:any;bandEnergy:any;census:any}}

function installAnalyser(){
  const size=2048,cosine=new Float64Array(size),sine=new Float64Array(size);
  for(let i=0;i<size;i++){cosine[i]=Math.cos(2*Math.PI*i/size);sine[i]=-Math.sin(2*Math.PI*i/size)}
  function spectrum(data:Float32Array){
    const power=new Float64Array(size/2);
    for(let start=0;start<Math.max(1,data.length);start+=size/2){
      const re=new Float64Array(size),im=new Float64Array(size);
      for(let i=0;i<size;i++)re[i]=(data[start+i]||0)*(.5-.5*cosine[i]);
      for(let i=1,j=0;i<size;i++){
        let bit=size>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;
        if(i<j){const held=re[i];re[i]=re[j];re[j]=held}
      }
      for(let span=2;span<=size;span<<=1)for(let from=0;from<size;from+=span)for(let k=0;k<span/2;k++){
        const cos=cosine[k*size/span],sin=sine[k*size/span],a=from+k,b=a+span/2;
        const x=re[b]*cos-im[b]*sin,y=re[b]*sin+im[b]*cos;
        re[b]=re[a]-x;im[b]=im[a]-y;re[a]+=x;im[a]+=y;
      }
      for(let i=0;i<size/2;i++)power[i]+=re[i]*re[i]+im[i]*im[i];
    }
    return power;
  }
  window.analyse=(buffer:AudioBuffer,label:string)=>{
    const left=buffer.getChannelData(0),right=buffer.getChannelData(1),rate=buffer.sampleRate,count=buffer.length;
    const mono=new Float32Array(count);
    let peak=0,finite=true,leftEnergy=0,rightEnergy=0,sum=0,flat=0,run=0;
    for(let i=0;i<count;i++){
      if(!Number.isFinite(left[i])||!Number.isFinite(right[i]))finite=false;
      mono[i]=(left[i]+right[i])/2;sum+=mono[i];
      peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
      leftEnergy+=left[i]*left[i];rightEnergy+=right[i]*right[i];
      // A clipped wave shows up as identical neighbours at a high level.
      run=i&&Math.abs(left[i])>.5&&left[i]===left[i-1]?run+1:0;flat=Math.max(flat,run);
    }
    let from=0,to=count-1;
    while(from<to&&Math.abs(mono[from])<peak*.01)from++;
    while(to>from&&Math.abs(mono[to])<peak*.01)to--;
    let energy=0;for(let i=from;i<=to;i++)energy+=mono[i]*mono[i];
    const power=spectrum(mono);let weighted=0,total=0;
    power.forEach((value,bin)=>{weighted+=value*bin*rate/2048;total+=value});
    const tailFrames=Math.floor(rate*.005);let tail=0;
    for(let i=count-tailFrames;i<count;i++)tail=Math.max(tail,Math.abs(left[i]),Math.abs(right[i]));
    return{label,frames:count,length:count/rate,audible:(to-from)/rate,peak,rms:Math.sqrt(energy/(to-from+1)),
      centroid:weighted/total,first:Math.abs(left[0]),tail,finite,left:Math.sqrt(leftEnergy/count),
      right:Math.sqrt(rightEnergy/count),flat,offset:Math.abs(sum/count)};
  };
  window.bandEnergy=(buffer:AudioBuffer,low:number,high:number,from:number,to:number)=>{
    const rate=buffer.sampleRate,power=spectrum(buffer.getChannelData(0).slice(from*rate,to*rate));
    let total=0;power.forEach((value,bin)=>{const hertz=bin*rate/2048;if(hertz>=low&&hertz<=high)total+=value});
    return total;
  };
}

async function load(page:Page){
  await page.evaluate(installAnalyser);
  await page.addScriptTag({path:MODULE});
}
async function renderAll(page:Page,items:{label:string;name:string;opts:any}[]):Promise<Report[]>{
  return page.evaluate(async list=>{
    const reports=[];
    for(const item of list){
      const buffer=await window.MorrowAudio._render(item.name,item.opts,44100);
      if(!buffer)throw new Error('nothing rendered for '+item.label);
      reports.push(window.analyse(buffer,item.label));
    }
    return reports;
  },items);
}
const catalogue=()=>[
  ...WEAPONS.map(weapon=>({label:'shot '+weapon,name:'shot',opts:{weapon} as any})),
  {label:'shot energy_sniper (orb)',name:'shot',opts:{weapon:'energy_sniper',kind:'energy_orb'}},
  ...WEAPONS.map(weapon=>({label:'impact '+weapon,name:'impact',opts:{weapon} as any})),
  ...[45,87,130].map(strength=>({label:'explosion '+strength,name:'explosion',opts:{strength} as any})),
  ...NAMES.filter(name=>!['shot','impact','explosion'].includes(name)).map(name=>({label:name,name,opts:{} as any})),
];
// Averages over seeds, since every play is slightly different by design.
async function measure(page:Page,items:{label:string;name:string;opts:any}[]){
  const runs=await renderAll(page,items.flatMap(item=>SEEDS.map(seed=>({...item,opts:{...item.opts,seed}}))));
  return items.map((item,index)=>{
    const group=runs.slice(index*SEEDS.length,(index+1)*SEEDS.length);
    const mean=(key:keyof Report)=>group.reduce((sum,run)=>sum+Number(run[key]),0)/group.length;
    return{label:item.label,runs:group,length:mean('length')-.06,audible:mean('audible'),peak:mean('peak'),
      rms:mean('rms'),centroid:mean('centroid')};
  });
}

test('every sound renders clean, finite and back to silence',async({page},info)=>{
  await load(page);
  expect(await page.evaluate(()=>window.MorrowAudio._names.slice().sort())).toEqual(NAMES.slice().sort());
  expect(await page.evaluate(()=>window.MorrowAudio._weapons)).toEqual(WEAPONS);
  const rows=await measure(page,catalogue());
  const table=['| sound | length s | audible s | peak | RMS | centroid Hz |','|---|---|---|---|---|---|',
    ...rows.map(row=>`| ${row.label} | ${row.length.toFixed(2)} | ${row.audible.toFixed(2)} | ${row.peak.toFixed(3)} | ${row.rms.toFixed(3)} | ${Math.round(row.centroid)} |`)].join('\n');
  const file=info.outputPath('audio-measurements.md');
  writeFileSync(file,table);await info.attach('audio-measurements',{path:file,contentType:'text/markdown'});
  if(process.env.AUDIO_TABLE)writeFileSync(process.env.AUDIO_TABLE,table);
  for(const row of rows)for(const run of row.runs){
    const quiet=/ui_hover|impact flame/.test(row.label);
    expect.soft(run.finite,row.label+' has no NaN').toBe(true);
    expect.soft(run.peak,row.label+' is audible').toBeGreaterThan(quiet?.015:.06);
    expect.soft(run.peak,row.label+' keeps headroom').toBeLessThan(.93);
    expect.soft(run.flat,row.label+' is not clipped').toBeLessThan(3);
    expect.soft(run.length,row.label+' is not too long').toBeLessThan(/match_end/.test(row.label)?2.2:1.75);
    expect.soft(run.audible,row.label+' is not empty').toBeGreaterThan(.008);
    expect.soft(run.first,row.label+' starts at zero').toBeLessThan(1e-4);
    expect.soft(run.tail,row.label+' ends at zero').toBeLessThan(1e-4);
    expect.soft(run.offset,row.label+' has no DC offset').toBeLessThan(.01);
  }
});

test('the fourteen weapons can be told apart',async({page})=>{
  await load(page);
  for(const name of ['shot','impact']){
    const rows=await measure(page,WEAPONS.map(weapon=>({label:weapon,name,opts:{weapon}})));
    const ratio=(a:number,b:number)=>Math.max(a,b)/Math.min(a,b);
    for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
      const a=rows[i],b=rows[j];
      const apart=ratio(a.centroid,b.centroid)>=1.2||ratio(a.audible,b.audible)>=1.25;
      expect.soft(apart,`${name} ${a.label} (${Math.round(a.centroid)} Hz, ${a.audible.toFixed(2)} s) vs `+
        `${b.label} (${Math.round(b.centroid)} Hz, ${b.audible.toFixed(2)} s)`).toBe(true);
    }
  }
});

test('hit is short and bright, hurt is low, bigger blasts are bigger',async({page})=>{
  await load(page);
  const[hit,hurt,small,large]=await measure(page,[
    {label:'hit',name:'hit',opts:{}},{label:'hurt',name:'hurt',opts:{}},
    {label:'small',name:'explosion',opts:{strength:45}},{label:'large',name:'explosion',opts:{strength:130}}]);
  expect(hit.length).toBeLessThan(.1);
  expect(hit.centroid).toBeGreaterThan(2000);
  expect(hurt.centroid).toBeLessThan(500);
  expect(large.length).toBeGreaterThan(small.length*1.4);
  expect(large.peak).toBeGreaterThan(small.peak*1.2);
  expect(large.centroid).toBeLessThan(small.centroid);
  // In a busy fight the hit still has to lift its own band clearly.
  const lift=await page.evaluate(async()=>{
    const at=.3,fight:any[]=[{name:'explosion',opts:{strength:90},at:.12}];
    for(let i=0;i<7;i++)fight.push({name:'shot',opts:{weapon:'rotary',own:true},at:i*.1},
      {name:'shot',opts:{weapon:'flame',own:false},at:i*.1});
    const band=async(mix:any[])=>window.bandEnergy(await window.MorrowAudio._render(mix,{seed:9}),1900,3900,at,at+.06);
    return 10*Math.log10(await band([...fight,{name:'hit',opts:{own:true},at}])/await band(fight));
  });
  expect(lift).toBeGreaterThan(6);
});

test('repeats vary slightly and a seed repeats exactly',async({page})=>{
  await load(page);
  const result=await page.evaluate(async()=>{
    const take=async(seed:number)=>(await window.MorrowAudio._render('shot',{weapon:'rotary',seed},44100)).getChannelData(0);
    const difference=(a:Float32Array,b:Float32Array)=>a.reduce((sum,value,i)=>sum+Math.abs(value-(b[i]||0)),0);
    const one=await take(1),again=await take(1),two=await take(2);
    return{same:difference(one,again),other:difference(one,two)};
  });
  // Summed over the whole sound; the browser's own rounding is around 1e-6.
  expect(result.same).toBeLessThan(1e-4);
  expect(result.other).toBeGreaterThan(1);
  const centroids=(await renderAll(page,SEEDS.map(seed=>({label:'pulse',name:'shot',opts:{weapon:'pulse',seed}})))).map(run=>run.centroid);
  expect(Math.max(...centroids)/Math.min(...centroids)).toBeGreaterThan(1.01);
  expect(Math.max(...centroids)/Math.min(...centroids)).toBeLessThan(1.35);
});

test('position sets pan, level and brightness',async({page})=>{
  await load(page);
  await page.evaluate(()=>window.MorrowAudio.setListener(1500,1000));
  const at=(x:number,y=1000)=>({label:String(x),name:'shot',opts:{weapon:'scatter',seed:4,x,y}});
  const[near,left,right,middle,far]=await renderAll(page,[at(1500),at(1100),at(1900),at(2100),at(2600)]);
  expect(near.left).toBeCloseTo(near.right,5);
  expect(left.left).toBeGreaterThan(left.right*1.5);
  expect(right.right).toBeGreaterThan(right.left*1.5);
  expect(left.left).toBeCloseTo(right.right,3);
  expect(near.rms).toBeGreaterThan(right.rms);
  expect(right.rms).toBeGreaterThan(middle.rms);
  expect(middle.rms).toBeGreaterThan(far.rms*2);
  expect(near.centroid).toBeGreaterThan(middle.centroid);
  expect(middle.centroid).toBeGreaterThan(far.centroid);
  const silent=await page.evaluate(()=>window.MorrowAudio._render('shot',{weapon:'scatter',x:1500+1401,y:1000}));
  expect(silent).toBeNull();
  // No coordinates, or broken ones, means centred and at full level.
  const[plain,broken]=await renderAll(page,[{label:'plain',name:'shot',opts:{weapon:'scatter',seed:4}},
    {label:'broken',name:'shot',opts:{weapon:'scatter',seed:4,x:NaN,y:undefined}}]);
  expect(plain.peak).toBeCloseTo(near.peak,5);
  expect(broken.peak).toBeCloseTo(near.peak,5);
});

test('the master chain keeps quiet sounds at level and never clips',async({page})=>{
  await load(page);
  const result=await page.evaluate(async()=>{
    const audio=window.MorrowAudio,seed=3;
    const level=async(opts:any)=>window.analyse(await audio._render('ui_click',{seed,...opts}),'').rms;
    const all=audio._names.map((name:string)=>({name,opts:{strength:130},at:0})).slice(0,20);
    const blasts=Array.from({length:20},()=>({name:'explosion',opts:{strength:130},at:0}));
    const guns=audio._weapons.concat(audio._weapons).slice(0,20).map((weapon:string)=>({name:'shot',opts:{weapon},at:0}));
    const mixes=[];
    for(const[label,mix]of[['20 names',all],['20 blasts',blasts],['20 guns',guns]]as any)
      for(const rate of[44100,48000])mixes.push(window.analyse(await audio._render(mix,{seed},rate),label));
    return{ratio:await level({})/await level({dry:true}),mixes};
  });
  expect(result.ratio).toBeGreaterThan(.93);
  expect(result.ratio).toBeLessThan(1.07);
  for(const mix of result.mixes){
    expect(mix.finite,mix.label).toBe(true);
    expect(mix.peak,mix.label).toBeLessThan(.945);
    expect(mix.peak,mix.label).toBeGreaterThan(.4);
    expect(mix.flat,mix.label+' has no flat tops').toBeLessThan(4);
    expect(mix.tail,mix.label).toBeLessThan(1e-3);
  }
});

test('ambience is quiet, different per map and free of clicks',async({page})=>{
  await load(page);
  const result=await page.evaluate(async()=>{
    const reports:any={};
    for(const map of['tidal','glass','ember']){
      const buffer=await window.MorrowAudio._render('ambience',{map,duration:14,seed:5},44100);
      const data=buffer.getChannelData(0);let step=0;
      for(let i=1;i<data.length;i++)step=Math.max(step,Math.abs(data[i]-data[i-1]));
      reports[map]={...window.analyse(buffer,map),step};
    }
    const shot=window.analyse(await window.MorrowAudio._render('shot',{weapon:'rotary',seed:1},44100),'');
    return{reports,shot};
  });
  const{tidal,glass,ember}=result.reports;
  for(const bed of[tidal,glass,ember]){
    expect.soft(bed.finite).toBe(true);
    expect.soft(bed.rms,bed.label+' can be heard').toBeGreaterThan(.001);
    expect.soft(bed.rms,bed.label+' stays under a light gun').toBeLessThan(result.shot.rms*.35);
    expect.soft(bed.peak,bed.label).toBeLessThan(.12);
    expect.soft(bed.step,bed.label+' has no jumps').toBeLessThan(.06);
  }
  expect(glass.centroid).toBeGreaterThan(tidal.centroid*1.3);
  expect(tidal.centroid).toBeGreaterThan(ember.centroid*1.3);
  console.log('ambience '+JSON.stringify(Object.values(result.reports).map((bed:any)=>
    ({map:bed.label,peak:+bed.peak.toFixed(4),rms:+bed.rms.toFixed(4),centroid:Math.round(bed.centroid)}))));
});

// ----------------------------------------------------------- live context ---
function installCensus(){
  const census={created:0,live:new Set<AudioNode>(),contexts:0};window.census=census;
  const proto=BaseAudioContext.prototype as any;
  for(const key of Object.getOwnPropertyNames(proto)){
    if(!key.startsWith('create')||/Buffer$|PeriodicWave/.test(key))continue;
    const original=proto[key];
    proto[key]=function(...args:any[]){const node=original.apply(this,args);census.created++;census.live.add(node);return node};
  }
  const disconnect=AudioNode.prototype.disconnect as any;
  (AudioNode.prototype as any).disconnect=function(...args:any[]){census.live.delete(this);return disconnect.apply(this,args)};
  const Native=window.AudioContext;
  window.AudioContext=class extends Native{constructor(options?:AudioContextOptions){super(options);census.contexts++}};
}
async function live(page:Page){
  await page.evaluate(installCensus);
  await load(page);
  await page.evaluate(()=>document.addEventListener('pointerdown',()=>window.MorrowAudio.unlock()));
  await page.mouse.click(20,20);
  await expect.poll(()=>page.evaluate(()=>window.MorrowAudio._stats().state)).toBe('running');
}
const stats=(page:Page)=>page.evaluate(()=>window.MorrowAudio._stats());

test('live playback plays every sound, then releases every node',async({page})=>{
  await live(page);
  const played=await page.evaluate(async()=>{
    const audio=window.MorrowAudio;audio.unlock();audio.unlock();
    const missed:string[]=[];
    const fire=async(name:string,opts:any)=>{
      const before=audio._stats().played;audio.play(name,opts);
      if(audio._stats().played!==before+1)missed.push(name+' '+(opts.weapon||''));
      await new Promise(done=>setTimeout(done,20));
    };
    for(const name of audio._names)if(name!=='shot'&&name!=='impact')await fire(name,{own:true});
    for(const weapon of audio._weapons){await fire('shot',{weapon,own:true});await fire('impact',{weapon,own:true})}
    return{missed,contexts:window.census.contexts};
  });
  expect(played.missed).toEqual([]);
  expect(played.contexts).toBe(1);
  await expect.poll(async()=>(await stats(page)).active,{timeout:8000}).toBe(0);
  // Only the seven fixed master nodes may remain connected.
  expect(await page.evaluate(()=>window.census.live.size)).toBe(7);
});

test('rate and overlap limits hold under sustained fire',async({page})=>{
  await live(page);
  const result=await page.evaluate(async()=>{
    const audio=window.MorrowAudio,read=()=>audio._stats();
    const wait=(ms:number)=>new Promise(done=>setTimeout(done,ms));
    const burst=async(calls:()=>void)=>{const before=read().played;calls();const count=read().played-before;await wait(200);return count};
    const pellets=await burst(()=>{for(let i=0;i<7;i++)audio.play('shot',{weapon:'scatter',own:true})});
    const same=await burst(()=>{for(let i=0;i<50;i++)audio.play('hit',{own:true})});
    audio.setListener(0,0);
    // A far gun first, then the player's own in the same frame: both must sound.
    const own=await burst(()=>{audio.play('shot',{weapon:'pulse',x:900,y:0});audio.play('shot',{weapon:'pulse',x:10,y:0,own:true})});
    const nearer=await burst(()=>{audio.play('shot',{weapon:'prism',x:1100,y:0});audio.play('shot',{weapon:'prism',x:100,y:0})});
    const away=await burst(()=>audio.play('shot',{weapon:'pulse',x:1500,y:0}));
    let most=0;const start=read().played,began=performance.now();
    while(performance.now()-began<1500){
      for(const weapon of audio._weapons)audio.play('shot',{weapon,x:200,y:0});
      audio.play('explosion',{strength:130});audio.play('impact',{weapon:'rotary'});audio.play('hit',{own:true});
      most=Math.max(most,read().active);await wait(8);
    }
    return{pellets,same,own,nearer,away,most,rate:(read().played-start)/1.5,flood:read()};
  });
  expect(result.pellets).toBe(1);
  expect(result.same).toBe(1);
  expect(result.own).toBe(2);
  expect(result.nearer).toBe(2);
  expect(result.away).toBe(0);
  expect(result.most).toBeGreaterThan(5);
  // Stolen voices linger for 45 ms while they fade, so allow a few above 30.
  expect(result.most).toBeLessThanOrEqual(45);
  expect(result.flood.limited).toBeGreaterThan(100);
  console.log('flood '+JSON.stringify({most:result.most,perSecond:Math.round(result.rate),...result.flood}));
  await expect.poll(async()=>(await stats(page)).active,{timeout:8000}).toBe(0);
});

test('ten rounds a second pass the limiter one by one',async({page})=>{
  await live(page);
  const counts=await page.evaluate(async()=>{
    const audio=window.MorrowAudio,result:any={};
    for(const weapon of['rotary','flame']){
      const before=audio._stats().played;let most=0;
      for(let i=0;i<10;i++){
        audio.play('shot',{weapon,own:true});most=Math.max(most,audio._stats().active);
        await new Promise(done=>setTimeout(done,100));
      }
      result[weapon]={played:audio._stats().played-before,most};
      await new Promise(done=>setTimeout(done,500));
    }
    return result;
  });
  expect(counts.rotary.played).toBe(10);
  expect(counts.flame.played).toBe(10);
  // The lane limit is four. How many overlap in real time depends on the
  // machine, so separation is checked on the rendered length instead.
  expect(counts.rotary.most).toBeLessThanOrEqual(5);
  expect(counts.flame.most).toBeLessThanOrEqual(5);
  const[rotary,flame]=await measure(page,['rotary','flame'].map(weapon=>({label:weapon,name:'shot',opts:{weapon}})));
  expect(rotary.length,'each round ends before the next').toBeLessThan(.08);
  expect(flame.audible,'puffs overlap into one roar').toBeGreaterThan(.2);
});

test('preparing opens the device in silence, and the first press only wakes it',async({page})=>{
  await page.evaluate(installCensus);
  await load(page);
  await page.evaluate(()=>window.MorrowAudio.prepare());
  await expect.poll(()=>page.evaluate(()=>window.census.contexts),{timeout:20_000}).toBe(1);
  // Nobody has touched the page yet: it stays silent and nothing piles up.
  const before=await page.evaluate(async()=>{
    const audio=window.MorrowAudio;audio.setAmbience('tidal');
    for(let i=0;i<8;i++){audio.play('ui_hover',{own:true});await new Promise(done=>setTimeout(done,40))}
    return{created:window.census.created,...audio._stats()};
  });
  expect(before).toMatchObject({created:0,played:0,ambience:null,state:'suspended'});
  await page.evaluate(()=>document.addEventListener('pointerdown',()=>window.MorrowAudio.unlock()));
  await page.mouse.click(20,20);
  await expect.poll(async()=>(await stats(page)).state).toBe('running');
  await expect.poll(async()=>(await stats(page)).ambience).toBe('tidal');
  expect(await page.evaluate(()=>window.census.contexts)).toBe(1);
  // With the sound off there is no reason to open a device at all.
  await page.evaluate(installCensus);await load(page);
  await page.evaluate(()=>{const audio=window.MorrowAudio;audio.setVolume(0);audio.prepare()});
  await page.waitForTimeout(1500);
  expect(await page.evaluate(()=>({contexts:window.census.contexts,state:window.MorrowAudio._stats().state}))).toEqual({contexts:0,state:null});
});

test('volume zero creates no nodes and hiding the page suspends',async({page})=>{
  await page.evaluate(installCensus);
  await load(page);
  const muted=await page.evaluate(async()=>{
    const audio=window.MorrowAudio;audio.setVolume(0);audio.unlock();audio.setAmbience('tidal');
    await new Promise(done=>setTimeout(done,150));
    for(const name of audio._names)audio.play(name,{x:1,y:1,own:true});
    await new Promise(done=>setTimeout(done,100));
    return{created:window.census.created,state:audio._stats().state};
  });
  expect(muted.created).toBe(0);
  expect(muted.state).toBe('suspended');
  await page.evaluate(()=>window.MorrowAudio.setVolume(.5));
  await expect.poll(async()=>(await stats(page)).state).toBe('running');
  await expect.poll(async()=>(await stats(page)).ambience).toBe('tidal');
  const setHidden=(value:boolean)=>page.evaluate(state=>{
    Object.defineProperty(document,'hidden',{configurable:true,get:()=>state});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await setHidden(true);
  await expect.poll(async()=>(await stats(page)).state).toBe('suspended');
  const whileHidden=await page.evaluate(()=>{
    const before=window.census.created;window.MorrowAudio.play('hit',{own:true});return window.census.created-before;
  });
  expect(whileHidden).toBe(0);
  await setHidden(false);
  await expect.poll(async()=>(await stats(page)).state).toBe('running');
});

test('switching ambience fades over and frees the old bed',async({page})=>{
  await live(page);
  const change=(map:string|null)=>page.evaluate(id=>window.MorrowAudio.setAmbience(id),map);
  await change('tidal');expect((await stats(page)).ambience).toBe('tidal');
  const one=await page.evaluate(()=>window.census.live.size);
  await change('glass');await change('ember');
  expect((await stats(page)).ambience).toBe('ember');
  // Old beds are still fading here, so more nodes than one bed are alive.
  expect(await page.evaluate(()=>window.census.live.size)).toBeGreaterThan(one);
  const created=await page.evaluate(()=>window.census.created);
  await change('ember');
  expect(await page.evaluate(()=>window.census.created)).toBe(created);
  await change(null);
  await expect.poll(()=>page.evaluate(()=>window.census.live.size),{timeout:12000}).toBe(7);
  expect((await stats(page)).ambience).toBeNull();
});

test('bad input and missing Web Audio never throw',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const abuse=()=>page.evaluate(async()=>{
    const audio=window.MorrowAudio,odd:any[]=[undefined,null,NaN,Infinity,-1,'x',{},[]];
    audio.unlock();
    for(const value of odd){
      audio.setVolume(value);audio.setListener(value,value);audio.setAmbience(value);audio.play(value,value);
      audio.play('shot',{weapon:value,kind:value,x:value,y:value});audio.play('explosion',{strength:value});
    }
    for(const name of['nope','constructor','toString','__proto__'])audio.play(name,{});
    audio.setVolume(1);audio.play('hit');
    return{unknown:await audio._render('nope',{}),proto:await audio._render('constructor',{})};
  });
  await load(page);
  expect(await abuse()).toEqual({unknown:null,proto:null});
  await page.goto('about:blank');
  await page.evaluate(()=>{for(const key of['AudioContext','webkitAudioContext','OfflineAudioContext','webkitOfflineAudioContext'])
    Object.defineProperty(window,key,{value:undefined,configurable:true})});
  await load(page);
  expect(await abuse()).toEqual({unknown:null,proto:null});
  expect(await page.evaluate(()=>window.MorrowAudio._render('hit',{}))).toBeNull();
  // A constructor that throws, as some locked down browsers do.
  await page.goto('about:blank');
  await page.evaluate(()=>{(window as any).AudioContext=function(){throw new Error('blocked')}});
  await load(page);await abuse();
  expect(errors).toEqual([]);
});

test('the module ships no external audio',()=>{
  const source=readFileSync(MODULE,'utf8');
  expect(source).not.toMatch(/fetch\(|XMLHttpRequest|decodeAudioData|\.(mp3|ogg|wav)\b/);
  // The one clip is a tenth of a second of silence. Loading it wakes the sound
  // device in the background; it is never played.
  expect(source.match(/new Audio\(/g)).toHaveLength(1);
  expect(source.match(/data:audio/g)).toHaveLength(1);
  expect(source).not.toMatch(/\.play\(/);
  const [,head,body,times]=source.match(/data:audio\/wav;base64,([\w+/]+)'\+'([\w+/]+)'\.repeat\((\d+)\)/)!;
  const samples=Buffer.from(head+body.repeat(Number(times)),'base64').subarray(44);
  expect(samples.length).toBe(802);expect(samples.every(level=>level===128)).toBe(true);
});
