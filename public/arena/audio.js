// Morrow Fields sound module. Every sound is synthesised here with Web Audio;
// there are no audio files. Exposes window.MorrowAudio and never throws into
// the caller, so the game loop can fire and forget.
(()=>{
  'use strict';

  const SILENT_DISTANCE=1400;   // World pixels; beyond this nothing is created.
  const NEAR_DISTANCE=120;      // Full level inside this radius.
  const MAX_VOICES=30;
  const CEILING=.94;            // Hard upper bound of the master output.
  const AMBIENCE_FADE=.55;      // Time constant in seconds, about 1.6s to settle.
  const WEAPONS=['pulse','lobber','flame','rotary','flare','prism','seeker','cursor','scatter',
    'rapid_flare','rapid_lobber','healing_wave','energy_sniper','bug'];
  // Projectile kinds, used only when the caller has no weapon name to pass.
  const KIND_TO_WEAPON={bolt:'pulse',arc:'lobber',rocket:'flare',ricochet:'prism',heal_beam:'healing_wave',
    energy_ray:'energy_sniper',energy_orb:'energy_sniper'};

  const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
  const finite=value=>typeof value==='number'&&Number.isFinite(value);

  // ---------------------------------------------------------------- noise ---
  // One white and one brown buffer per sample rate, shared by every voice.
  const noiseCache=new Map();
  function seeded(seed){
    let state=(seed>>>0)||1;
    return()=>{
      state=(state+0x6D2B79F5)>>>0;
      let mixed=Math.imul(state^(state>>>15),1|state);
      mixed=(mixed+Math.imul(mixed^(mixed>>>7),61|mixed))^mixed;
      return((mixed^(mixed>>>14))>>>0)/4294967296;
    };
  }
  function noiseBuffer(ctx,color){
    const key=color+ctx.sampleRate,cached=noiseCache.get(key);
    if(cached)return cached;
    const seconds=color==='brown'?5:2,length=Math.floor(ctx.sampleRate*seconds),fade=Math.floor(ctx.sampleRate*.25);
    const random=seeded(color==='brown'?7919:104729),raw=new Float32Array(length+fade);
    let level=0,drift=0;
    for(let i=0;i<raw.length;i++){
      const white=random()*2-1;
      // The slow average is taken out again so brown noise carries no offset.
      if(color==='brown'){level=level*.985+white*.12;drift+=(level-drift)*.006;raw[i]=level-drift}else raw[i]=white;
    }
    // Crossfade the seam: brown noise wanders, so a plain loop would click.
    const buffer=ctx.createBuffer(1,length,ctx.sampleRate),data=buffer.getChannelData(0);
    let peak=0;
    for(let i=0;i<length;i++){
      const mix=i<fade?i/fade:1;
      data[i]=mix<1?raw[i]*Math.sqrt(mix)+raw[length+i]*Math.sqrt(1-mix):raw[i];
      peak=Math.max(peak,Math.abs(data[i]));
    }
    for(let i=0;i<length;i++)data[i]/=peak;
    noiseCache.set(key,buffer);
    return buffer;
  }

  // ---------------------------------------------------------------- voice ---
  // A voice owns every node of one sound. Layers go through its output gain.
  function createVoice(ctx,at,random){
    const output=ctx.createGain(),voice={ctx,output,nodes:[output],sources:[],end:at,random,tune:1};
    const keep=node=>{voice.nodes.push(node);return node};
    // Every layer envelope starts and finishes at exactly zero.
    function envelope(start,duration,attack,level,hold=0){
      const gain=keep(ctx.createGain()),param=gain.gain,release=Math.min(.012,duration*.2);
      const attackEnd=start+Math.min(attack,duration*.6),holdEnd=Math.min(attackEnd+hold,start+duration*.85);
      param.setValueAtTime(0,start);
      param.linearRampToValueAtTime(level,attackEnd);
      if(holdEnd>attackEnd)param.setValueAtTime(level,holdEnd);
      param.exponentialRampToValueAtTime(level*.004,start+duration-release*.5);
      param.linearRampToValueAtTime(0,start+duration);
      return gain;
    }
    function finish(source,start,duration,offset){
      if(offset===undefined)source.start(start);else source.start(start,offset);
      source.stop(start+duration+.004);
      voice.sources.push(source);
      voice.end=Math.max(voice.end,start+duration+.004);
    }
    function sweep(param,from,to,start,duration){
      param.setValueAtTime(Math.max(1,from),start);
      if(to&&to!==from)param.exponentialRampToValueAtTime(Math.max(1,to),start+duration);
    }
    function filter(type,from,to,q,start,duration){
      const node=keep(ctx.createBiquadFilter());node.type=type;node.Q.value=q;
      const limit=ctx.sampleRate*.45;
      sweep(node.frequency,Math.min(from,limit),to&&Math.min(to,limit),start,duration);
      return node;
    }
    voice.tone=options=>{
      const{delay=0,type='sine',from,to,glide,duration,attack=.002,hold=0,level,lowpass,lowpassTo,
        fm,tremolo}=options;
      const start=at+delay,osc=keep(ctx.createOscillator());
      osc.type=type;sweep(osc.frequency,from*voice.tune,to&&to*voice.tune,start,glide||duration);
      if(fm){
        // Inharmonic partials for glass and metal; the index decays faster than the body.
        const modulator=keep(ctx.createOscillator()),depth=keep(ctx.createGain());
        modulator.type=fm.type||'sine';modulator.frequency.value=(fm.hertz||from*fm.ratio)*voice.tune;
        depth.gain.setValueAtTime(fm.depth,start);
        depth.gain.exponentialRampToValueAtTime(Math.max(.01,fm.depth*(fm.sustain??.05)),start+duration);
        modulator.connect(depth);depth.connect(osc.frequency);finish(modulator,start,duration);
      }
      let tail=osc;
      if(lowpass){const node=filter('lowpass',lowpass,lowpassTo,.7,start,duration);tail.connect(node);tail=node}
      if(tremolo){
        const lfo=keep(ctx.createOscillator()),depth=keep(ctx.createGain()),stage=keep(ctx.createGain());
        lfo.type=tremolo.type||'sine';lfo.frequency.value=tremolo.rate;
        depth.gain.value=tremolo.depth*.5;stage.gain.value=1-tremolo.depth*.5;
        lfo.connect(depth);depth.connect(stage.gain);finish(lfo,start,duration);
        tail.connect(stage);tail=stage;
      }
      const gain=envelope(start,duration,attack,level,hold);
      tail.connect(gain);gain.connect(output);finish(osc,start,duration);
    };
    voice.noise=options=>{
      const{delay=0,color='white',type='bandpass',from,to,q=.8,duration,attack=.001,hold=0,level}=options;
      const start=at+delay,buffer=noiseBuffer(ctx,color),source=keep(ctx.createBufferSource());
      source.buffer=buffer;source.loop=true;
      const shape=filter(type,from*voice.tune,to&&to*voice.tune,q,start,duration);
      // A narrow filter lets little noise through. Scale by bandwidth so that
      // `level` means roughly the same loudness whatever the filter is.
      const centre=Math.sqrt(from*(to||from)),nyquist=ctx.sampleRate/2;
      const width=type==='bandpass'?centre/q*1.57:type==='lowpass'?centre:nyquist-centre;
      const boost=color==='brown'?1.5:clamp(Math.sqrt(7000/width),.7,4.5);
      const gain=envelope(start,duration,attack,level*boost,hold);
      source.connect(shape);shape.connect(gain);gain.connect(output);
      finish(source,start,duration,random()*(buffer.duration-.05));
    };
    voice.vary=(low,high)=>low+(high-low)*random();
    voice.release=()=>{
      if(voice.done)return;
      voice.done=true;
      for(const node of voice.nodes)try{node.disconnect()}catch{}
      voice.nodes.length=voice.sources.length=0;
    };
    return voice;
  }

  // -------------------------------------------------------------- weapons ---
  // Order inside each recipe: transient, body, tail.
  const SHOTS={
    // Slow, clean bolt: a bright needle with a small push behind it.
    pulse(v){
      v.noise({type:'highpass',from:3800,duration:.018,level:.3});
      v.tone({type:'triangle',from:1320,to:340,glide:.1,duration:.15,level:.34,fm:{ratio:1.5,depth:420}});
      v.tone({from:250,to:120,duration:.12,level:.26});
    },
    // Hollow tube launch; the blast itself comes later.
    lobber(v){
      v.noise({type:'lowpass',from:2400,to:500,duration:.03,level:.4});
      v.tone({from:215,to:66,glide:.16,duration:.3,level:.55});
      v.noise({from:470,to:260,q:2.4,duration:.24,attack:.004,level:.6});
    },
    // Ten puffs a second: soft attack and long overlap turn them into one roar.
    flame(v){
      v.noise({color:'brown',type:'lowpass',from:v.vary(620,900),to:260,duration:.34,attack:.05,hold:.06,level:.42});
      v.noise({from:v.vary(1300,2100),to:900,q:.6,duration:.26,attack:.035,hold:.03,level:.16});
      v.noise({delay:v.vary(.01,.09),from:v.vary(2600,3800),q:3,duration:.02,level:.1});
    },
    // Ten a second as well, but dry and very short so each tooth is separate.
    rotary(v){
      v.noise({from:v.vary(2300,3100),q:1.1,duration:.026,level:.5});
      v.tone({type:'square',from:470,to:170,duration:.05,level:.13,lowpass:2600});
      v.tone({from:v.vary(3300,3700),duration:.034,level:.06});
    },
    // Heavy rocket: ignition thump, then a climbing jet.
    flare(v){
      v.noise({type:'lowpass',from:5200,to:900,duration:.05,level:.38});
      v.tone({from:130,to:46,glide:.2,duration:.34,level:.55});
      v.noise({from:520,to:1900,q:.8,duration:.6,attack:.03,hold:.08,level:.5});
      v.tone({type:'sawtooth',from:88,to:150,duration:.42,attack:.03,level:.13,lowpass:620});
    },
    // Struck glass with inharmonic partials.
    prism(v){
      v.noise({type:'highpass',from:5200,duration:.012,level:.22});
      v.tone({from:1760,duration:.42,attack:.001,level:.25,fm:{ratio:1.41,depth:900}});
      v.tone({from:2637,duration:.28,attack:.001,level:.12});
      v.tone({from:440,to:392,duration:.13,level:.14});
    },
    // Homing dart: puff of gas plus a nervous rising whistle.
    seeker(v){
      v.noise({from:1100,to:600,q:.9,duration:.1,level:.42});
      v.tone({type:'sawtooth',from:440,to:930,duration:.4,attack:.012,hold:.08,level:.2,lowpass:2800,
        fm:{hertz:27,depth:64,sustain:.7}});
      v.tone({from:150,to:80,duration:.14,level:.22});
    },
    // Steered shot: two clear steps, like a compass locking on.
    cursor(v){
      v.noise({from:800,to:420,q:.9,duration:.12,level:.38});
      v.tone({type:'triangle',from:523,duration:.13,attack:.004,hold:.03,level:.26});
      v.tone({delay:.1,type:'triangle',from:784,to:800,duration:.36,attack:.006,hold:.05,level:.25});
      v.tone({from:165,to:92,duration:.18,level:.28});
    },
    // One wide blast with splinters scattered through the tail.
    scatter(v){
      v.noise({type:'highpass',from:2600,duration:.022,level:.42});
      v.noise({type:'lowpass',from:5600,to:480,duration:.26,level:.62});
      v.tone({from:172,to:52,glide:.13,duration:.24,level:.55});
      for(let i=0;i<4;i++)v.noise({delay:.03+i*.028+v.vary(0,.018),from:v.vary(2800,5200),q:5,duration:.024,level:.2});
    },
    // Lighter sibling of flare: higher and over quickly.
    rapid_flare(v){
      v.noise({type:'highpass',from:2400,duration:.02,level:.26});
      v.noise({from:1300,to:3600,q:.9,duration:.27,attack:.012,level:.5});
      v.tone({from:215,to:84,duration:.14,level:.38});
    },
    // Lighter sibling of lobber: a wooden knock instead of a tube.
    rapid_lobber(v){
      v.noise({from:1500,q:2,duration:.02,level:.42});
      v.tone({from:345,to:128,glide:.08,duration:.17,level:.48});
      v.tone({type:'triangle',from:690,to:410,duration:.07,level:.17});
    },
    // Friendly beam, four a second: breath and an open chord, no hard edge.
    healing_wave(v){
      v.noise({from:2600,to:3400,q:1.2,duration:.24,attack:.05,level:.07});
      v.tone({from:523,duration:.36,attack:.03,hold:.05,level:.16,tremolo:{rate:9,depth:.4}});
      v.tone({from:784,duration:.32,attack:.04,hold:.04,level:.11});
      v.tone({from:1046,to:1062,duration:.26,attack:.05,level:.06});
    },
    // Rail crack: very bright front, falling zap, electric shimmer behind it.
    energy_sniper(v,options){
      if(options.kind==='energy_orb'){
        v.noise({from:1600,to:700,q:1,duration:.06,level:.3});
        v.tone({from:150,to:235,duration:.5,attack:.02,hold:.1,level:.4,fm:{hertz:38,depth:70,sustain:.6}});
        v.tone({type:'triangle',from:470,to:600,duration:.42,attack:.03,hold:.05,level:.13,tremolo:{rate:22,depth:.7}});
        return;
      }
      v.noise({type:'highpass',from:5000,duration:.045,level:.42});
      v.tone({type:'sawtooth',from:3100,to:230,glide:.12,duration:.18,attack:.001,level:.24,lowpass:7500});
      v.tone({from:120,to:58,duration:.16,level:.2});
      v.noise({delay:.02,from:5600,to:3400,q:3.2,duration:.42,attack:.01,level:.36});
    },
    // Living ammunition: a buzzing chitter with a throaty resonance.
    bug(v){
      v.noise({from:1900,q:4,duration:.022,level:.34});
      v.tone({type:'sawtooth',from:205,to:265,duration:.3,attack:.008,hold:.08,level:.34,lowpass:1250,
        tremolo:{rate:43,depth:.95,type:'square'}});
      v.tone({delay:.03,type:'triangle',from:1150,to:760,duration:.2,attack:.006,level:.13,tremolo:{rate:31,depth:.9}});
    },
  };

  // Impacts sit below shots; weapons with a blast also get `explosion`.
  const IMPACTS={
    pulse(v){
      v.noise({from:2300,to:1200,q:1,duration:.05,level:.34});
      v.tone({type:'triangle',from:760,to:290,duration:.1,level:.2});
    },
    lobber(v){
      v.noise({type:'lowpass',from:900,to:300,duration:.09,level:.5});
      v.tone({from:150,to:70,duration:.17,level:.4});
    },
    flame(v){
      v.noise({type:'highpass',from:2800,duration:.17,attack:.02,level:.055});
      v.noise({color:'brown',type:'lowpass',from:500,duration:.13,attack:.02,level:.13});
    },
    rotary(v){
      v.noise({from:v.vary(1700,2500),q:2.4,duration:.024,level:.36});
      v.tone({from:v.vary(520,680),to:300,duration:.045,level:.12});
    },
    flare(v){
      v.noise({from:3000,to:900,q:.8,duration:.08,level:.36});
      v.tone({type:'triangle',from:240,to:86,duration:.2,level:.34});
    },
    prism(v){
      v.noise({type:'highpass',from:6000,duration:.01,level:.2});
      v.tone({from:3200*v.vary(.96,1.05),duration:.2,attack:.001,level:.17,fm:{ratio:1.47,depth:1200}});
      v.tone({from:4700,duration:.11,attack:.001,level:.07});
    },
    seeker(v){
      v.noise({from:1000,to:500,q:1.4,duration:.09,level:.42});
      v.tone({from:360,to:150,duration:.15,level:.26,fm:{ratio:2.76,depth:260}});
    },
    cursor(v){
      v.noise({from:1500,to:900,q:1.4,duration:.05,level:.3});
      v.tone({type:'triangle',from:784,to:392,duration:.17,level:.24});
    },
    scatter(v){
      for(let i=0;i<3;i++)v.noise({delay:i*.017+v.vary(0,.008),from:v.vary(2800,4600),q:3,duration:.024,level:.32});
      v.tone({from:290,to:150,duration:.06,level:.13});
    },
    rapid_flare(v){
      v.noise({from:3400,to:1700,q:.9,duration:.08,level:.42});
      v.tone({type:'triangle',from:380,to:150,duration:.11,level:.16});
    },
    rapid_lobber(v){
      v.noise({from:1250,to:700,q:1.8,duration:.04,level:.42});
      v.tone({from:285,to:120,duration:.12,level:.34});
    },
    healing_wave(v){
      v.noise({from:3000,q:1,duration:.12,attack:.03,level:.045});
      v.tone({from:880,to:932,duration:.24,attack:.018,level:.13});
      v.tone({from:1318,duration:.18,attack:.025,level:.06});
    },
    energy_sniper(v){
      v.noise({from:4800,to:2400,q:1.6,duration:.13,level:.4});
      v.tone({type:'sawtooth',from:1700,to:260,duration:.1,level:.13,lowpass:5000});
    },
    bug(v){
      v.noise({type:'lowpass',from:1700,to:320,duration:.12,level:.4});
      v.tone({from:330,to:135,duration:.15,level:.28,tremolo:{rate:38,depth:.8}});
    },
  };

  // --------------------------------------------------------------- events ---
  const EVENTS={
    // strength is the blast radius in world pixels, about 45 to 130.
    explosion(v,options){
      const radius=finite(options.strength)?options.strength:65,size=clamp((radius-45)/85,0,1.25);
      const power=.4+size*.6;
      v.noise({type:'highpass',from:2300-size*900,duration:.028,level:.42*power});
      v.noise({type:'lowpass',from:3400-size*900,to:170,duration:.38+size*.32,attack:.002,hold:.015,level:.72*power});
      v.tone({from:138-size*42,to:33,glide:.26+size*.2,duration:.44+size*.5,attack:.003,hold:.03,level:.85*power});
      v.tone({type:'triangle',from:235-size*60,to:58,duration:.16+size*.08,level:.3*power});
      v.noise({delay:.04,color:'brown',type:'lowpass',from:720-size*180,to:110,duration:.62+size*.85,
        attack:.05,hold:.05,level:.5*power});
      const debris=2+Math.round(size*4);
      for(let i=0;i<debris;i++)v.noise({delay:.12+v.vary(0,.24+size*.42),from:v.vary(900,2700),q:4,
        duration:v.vary(.02,.045),level:v.vary(.06,.15)});
    },
    // Own confirmed hit. Lives in the 2 to 5 kHz gap that explosions leave open.
    hit(v){
      v.noise({type:'highpass',from:5200,duration:.009,level:.34});
      v.tone({type:'triangle',from:2350,to:2050,duration:.055,attack:.001,level:.42});
      v.tone({delay:.012,from:3520,duration:.05,attack:.001,level:.2});
    },
    kill(v){
      v.noise({type:'highpass',from:4200,duration:.014,level:.32});
      v.tone({from:190,to:62,duration:.2,level:.42});
      v.tone({type:'triangle',from:988,duration:.12,attack:.001,level:.3});
      v.tone({delay:.075,type:'triangle',from:1480,duration:.32,attack:.001,level:.32});
      v.tone({delay:.075,from:2960,duration:.2,attack:.001,level:.1});
    },
    // Damage taken: low, blunt and slightly rough. The opposite of `hit`.
    hurt(v){
      v.noise({type:'lowpass',from:950,to:240,duration:.1,level:.6});
      v.tone({from:185,to:68,glide:.16,duration:.26,level:.58});
      v.tone({type:'sawtooth',from:128,to:84,duration:.2,attack:.004,level:.24,lowpass:560,tremolo:{rate:36,depth:.6}});
    },
    death(v){
      v.noise({type:'lowpass',from:2200,to:160,duration:.5,level:.5});
      v.tone({from:150,to:36,glide:.5,duration:.8,attack:.003,level:.55});
      v.tone({type:'sawtooth',from:392,to:62,glide:.85,duration:1.05,attack:.01,hold:.1,level:.2,lowpass:1500,lowpassTo:200});
      v.tone({type:'triangle',from:311,to:52,glide:.9,duration:1.1,attack:.01,hold:.1,level:.16});
    },
    pickup(v){
      v.noise({from:2600,q:1.6,duration:.018,level:.26});
      v.tone({type:'triangle',from:587,duration:.1,level:.27});
      v.tone({delay:.065,type:'triangle',from:880,duration:.2,level:.29});
      v.tone({delay:.065,from:1760,duration:.12,level:.07});
    },
    // Warm rising triad.
    health(v){
      v.noise({type:'lowpass',from:1400,to:600,duration:.05,attack:.006,level:.14});
      [440,554,659].forEach((note,i)=>v.tone({delay:i*.07,from:note,duration:.36-i*.02,attack:.012,hold:.03,level:.23}));
      v.tone({delay:.14,from:1318,duration:.26,attack:.02,level:.055});
    },
    // Two plates seating: clank, then a tighter lock.
    armor(v){
      v.noise({from:2100,q:1.3,duration:.03,level:.38});
      v.tone({from:392,duration:.2,attack:.001,level:.27,fm:{ratio:2.31,depth:620}});
      v.noise({delay:.095,from:2900,q:1.6,duration:.024,level:.34});
      v.tone({delay:.095,from:587,duration:.27,attack:.001,level:.24,fm:{ratio:2.31,depth:760}});
      v.tone({from:160,to:98,duration:.12,level:.3});
    },
    reload_start(v){
      v.noise({from:1750,q:2,duration:.026,level:.42});
      v.tone({from:320,to:215,duration:.05,level:.19});
      v.noise({delay:.085,from:900,to:1500,q:1.4,duration:.09,attack:.02,level:.24});
      v.noise({delay:.15,from:1150,q:2.4,duration:.03,level:.36});
    },
    reload_done(v){
      v.noise({from:1500,to:2900,q:1.5,duration:.06,attack:.014,level:.3});
      v.noise({delay:.07,from:2900,q:1.7,duration:.022,level:.5});
      v.tone({delay:.07,from:460,to:330,duration:.07,level:.26});
      v.tone({delay:.075,type:'triangle',from:1175,duration:.11,level:.13});
    },
    empty(v){
      v.noise({from:1350,q:3,duration:.02,level:.42});
      v.tone({type:'square',from:240,to:200,duration:.04,level:.09,lowpass:1300});
    },
    switch(v){
      v.noise({from:900,to:2300,q:1.1,duration:.075,attack:.022,level:.26});
      v.noise({delay:.07,from:2100,q:2.2,duration:.02,level:.34});
      v.tone({delay:.07,from:520,to:410,duration:.045,level:.15});
    },
    dash(v){
      v.noise({type:'highpass',from:3000,duration:.03,attack:.004,level:.1});
      v.noise({from:480,to:2100,q:.9,duration:.15,attack:.03,level:.5});
      v.noise({delay:.08,from:1900,to:420,q:.9,duration:.23,attack:.03,level:.42});
      v.tone({from:112,to:210,duration:.18,attack:.012,level:.28});
    },
    // A field closing around the pilot.
    shield(v){
      v.noise({from:1200,to:4200,q:2.2,duration:.34,attack:.08,level:.2});
      v.tone({from:196,to:294,glide:.22,duration:.68,attack:.03,hold:.18,level:.3});
      v.tone({type:'triangle',from:294,to:441,glide:.22,duration:.64,attack:.04,hold:.16,level:.17,tremolo:{rate:13,depth:.45}});
      v.tone({delay:.2,from:1176,duration:.4,attack:.01,level:.08,fm:{ratio:1.5,depth:240}});
    },
    // Ratchet, then a settled tone.
    repair(v){
      for(let i=0;i<3;i++){
        v.noise({delay:i*.082,from:1900+i*330,q:2.6,duration:.022,level:.38});
        v.tone({delay:i*.082,from:330+i*70,duration:.05,level:.16});
      }
      v.tone({delay:.25,from:494,duration:.36,attack:.012,hold:.05,level:.22});
      v.tone({delay:.25,from:740,duration:.32,attack:.02,hold:.04,level:.13});
    },
    levelup(v){
      v.noise({type:'highpass',from:5000,duration:.02,level:.12});
      [440,587,740,880].forEach((note,i)=>{
        v.tone({delay:i*.085,type:'triangle',from:note,duration:i===3?.62:.24,attack:.004,hold:i===3?.08:.02,level:.24});
        v.tone({delay:i*.085,from:note*2,duration:i===3?.42:.14,attack:.004,level:.06});
      });
      v.tone({from:110,to:147,duration:.5,attack:.02,level:.2});
      v.noise({delay:.26,type:'highpass',from:6000,duration:.5,attack:.06,level:.045});
    },
    upgrade(v){
      v.noise({from:3100,q:1.6,duration:.018,level:.24});
      v.tone({from:147,to:110,duration:.13,level:.28});
      [370,554].forEach(note=>v.tone({type:'triangle',from:note,duration:.16,level:.17}));
      [494,740,988].forEach(note=>v.tone({delay:.115,type:'triangle',from:note,duration:.42,attack:.004,hold:.04,level:.14}));
    },
    // Air pulled through a ring, out of tune with itself on purpose.
    portal(v){
      v.noise({from:420,to:3000,q:3,duration:.34,attack:.05,level:.5});
      v.noise({delay:.26,from:2900,to:500,q:3,duration:.42,attack:.05,level:.4});
      v.tone({from:220,to:660,glide:.38,duration:.7,attack:.04,hold:.15,level:.22,fm:{hertz:11,depth:34,sustain:.8}});
      v.tone({from:226,to:648,glide:.42,duration:.7,attack:.05,hold:.15,level:.17});
    },
    respawn(v){
      v.noise({from:500,to:3600,q:1.1,duration:.36,attack:.2,level:.24});
      v.tone({from:165,to:330,glide:.32,duration:.44,attack:.15,level:.24});
      [659,988].forEach((note,i)=>v.tone({delay:.32+i*.05,from:note,duration:.52,attack:.006,level:.2-i*.06}));
    },
    ui_click(v){
      v.noise({from:2600,q:1.8,duration:.012,level:.26});
      v.tone({type:'triangle',from:920,to:700,duration:.045,level:.2});
    },
    ui_hover(v){
      v.noise({from:3200,q:2,duration:.008,level:.05});
      v.tone({from:1250,duration:.032,attack:.004,level:.07});
    },
    match_end(v){
      v.noise({from:1400,to:500,q:.8,duration:.12,level:.26});
      v.tone({from:110,to:98,duration:1.5,attack:.004,level:.4});
      [294,440,587].forEach((note,i)=>v.tone({delay:i*.02,type:'triangle',from:note,duration:.7,attack:.008,hold:.12,level:.15}));
      [392,494,784].forEach((note,i)=>v.tone({delay:.42+i*.025,type:'triangle',from:note,duration:1.35,attack:.01,hold:.25,level:.15}));
      v.tone({delay:.42,from:1568,duration:.9,attack:.01,level:.045,fm:{ratio:1.5,depth:160}});
    },
  };

  // gap: shortest time between two of the same sound, in milliseconds.
  // max: how many may overlap. rank: who survives when the mix is full.
  // direct: skips the compressor so big blasts cannot duck it. Interface sounds
  // use it too, because a compressor needs 0.1 s after start to reach full level.
  const RULES={
    shot:{gap:60,max:12,rank:2,level:.8},
    impact:{gap:55,max:6,rank:1,level:.62},
    explosion:{gap:45,max:5,rank:3,level:.95},
    hit:{gap:55,max:3,rank:5,level:.95,direct:true},
    kill:{gap:90,max:2,rank:5,level:.95,direct:true},
    hurt:{gap:110,max:2,rank:5,level:.68,direct:true},
    death:{gap:120,max:3,rank:4,level:.8},
    pickup:{gap:80,max:2,rank:3,level:.8},
    health:{gap:120,max:2,rank:3,level:.85},
    armor:{gap:120,max:2,rank:3,level:.8},
    reload_start:{gap:150,max:2,rank:3,level:.7},
    reload_done:{gap:150,max:2,rank:3,level:.75},
    empty:{gap:130,max:1,rank:2,level:.65},
    switch:{gap:60,max:2,rank:2,level:.65},
    dash:{gap:100,max:3,rank:3,level:.8},
    shield:{gap:150,max:2,rank:3,level:.8},
    repair:{gap:150,max:2,rank:3,level:.8},
    levelup:{gap:300,max:1,rank:4,level:.85},
    upgrade:{gap:120,max:1,rank:4,level:.85},
    portal:{gap:120,max:3,rank:3,level:.75},
    respawn:{gap:150,max:2,rank:3,level:.8},
    ui_click:{gap:40,max:2,rank:2,level:.75,direct:true},
    ui_hover:{gap:45,max:1,rank:0,level:.75,direct:true},
    match_end:{gap:1000,max:1,rank:5,level:.9},
  };
  // The seven scatter pellets arrive as seven projectiles in one snapshot.
  const SHOT_GAPS={scatter:120,flame:70,rotary:45,healing_wave:120};
  const SHOT_MAX={flame:4,rotary:4,healing_wave:3};
  const IMPACT_GAPS={flame:130,scatter:80,healing_wave:140};

  function resolveSound(name,options){
    const key=String(name),rule=Object.prototype.hasOwnProperty.call(RULES,key)?RULES[key]:null;
    if(!rule)return null;
    if(key!=='shot'&&key!=='impact')return{key,group:key,rule,recipe:EVENTS[key],gap:rule.gap,max:rule.max};
    const weapon=[options.weapon,KIND_TO_WEAPON[options.kind],options.kind].find(id=>WEAPONS.includes(id))||'pulse';
    const shot=key==='shot';
    return{key,group:key+':'+weapon,rule,recipe:(shot?SHOTS:IMPACTS)[weapon],
      gap:(shot?SHOT_GAPS:IMPACT_GAPS)[weapon]||rule.gap,max:(shot&&SHOT_MAX[weapon])||(shot?5:3)};
  }

  // ------------------------------------------------------------- space ------
  const listener={x:0,y:0,known:false};
  function placement(options){
    if(!listener.known||!finite(options.x)||!finite(options.y))return{gain:1,pan:0,cutoff:0};
    const dx=options.x-listener.x,distance=Math.hypot(dx,options.y-listener.y);
    if(distance>=SILENT_DISTANCE)return null;
    const far=clamp((distance-NEAR_DISTANCE)/(SILENT_DISTANCE-NEAR_DISTANCE),0,1);
    return{
      gain:Math.pow(1-far,1.7),
      pan:clamp(dx/760,-1,1)*.88,
      cutoff:distance<=NEAR_DISTANCE?0:14000*Math.pow(500/14000,Math.pow(distance/SILENT_DISTANCE,1.1)),
    };
  }
  function buildVoice(ctx,at,sound,options,place,random,buses){
    const voice=createVoice(ctx,at,random);
    // About +-0.7 semitones and +-1 dB, so repeats never line up exactly.
    voice.tune=Math.pow(2,(random()*2-1)*.7/12);
    const others=sound.key==='shot'&&options.own===false?.78:1;
    voice.level=sound.rule.level*place.gain*others*(.89+random()*.22);
    voice.output.gain.value=voice.level;
    let tail=voice.output;
    const chain=node=>{voice.nodes.push(node);tail.connect(node);tail=node};
    if(place.cutoff){
      const air=ctx.createBiquadFilter();air.type='lowpass';air.Q.value=.5;
      air.frequency.value=Math.min(place.cutoff,ctx.sampleRate*.45);chain(air);
    }
    if(place.pan&&ctx.createStereoPanner){const panner=ctx.createStereoPanner();panner.pan.value=place.pan;chain(panner)}
    sound.recipe(voice,options);
    tail.connect(sound.rule.direct?buses.direct:buses.mix);
    return voice;
  }

  // ------------------------------------------------------------- master -----
  // mix -> compressor -> makeup cancel -+
  // direct -----------------------------+-> soft clip -> volume -> speakers
  let clipCurve=null;
  function softClip(){
    if(clipCurve)return clipCurve;
    // The table spans +-4. Linear up to KNEE, then bends towards CEILING.
    const size=8193,knee=.6,room=CEILING-knee;clipCurve=new Float32Array(size);
    for(let i=0;i<size;i++){
      const input=(i/(size-1)*2-1)*4,amount=Math.abs(input);
      const shaped=amount<=knee?amount:knee+room*Math.tanh((amount-knee)/room);
      clipCurve[i]=Math.sign(input)*shaped;
    }
    return clipCurve;
  }
  function buildMaster(ctx,volume){
    const mix=ctx.createGain(),direct=ctx.createGain(),compressor=ctx.createDynamicsCompressor();
    const makeup=ctx.createGain(),trim=ctx.createGain(),shaper=ctx.createWaveShaper(),master=ctx.createGain();
    const threshold=-12,knee=6,ratio=6;
    compressor.threshold.value=threshold;compressor.knee.value=knee;compressor.ratio.value=ratio;
    compressor.attack.value=.003;compressor.release.value=.16;
    makeup.gain.value=MAKEUP_CANCEL;
    trim.gain.value=.25;shaper.curve=softClip();
    master.gain.value=volume;
    mix.connect(compressor);compressor.connect(makeup);makeup.connect(trim);direct.connect(trim);
    trim.connect(shaper);shaper.connect(master);master.connect(ctx.destination);
    return{mix,direct,master};
  }
  // Browsers add a fixed boost after compression; this undoes it so quiet
  // sounds leave at the level they were written at. Measured in the tests.
  const MAKEUP_CANCEL=1/1.739;

  // ----------------------------------------------------------- ambience -----
  // Each bed is a few looping nodes; birds and insects are short voices.
  function ambienceBed(ctx,at,map,random){
    const output=ctx.createGain(),nodes=[output],sources=[];
    const keep=node=>{nodes.push(node);return node};
    function layer({color='brown',type='lowpass',from,q=.7,level,sway=0,swayRate=.1,drift=0,driftRate=.07}){
      const source=keep(ctx.createBufferSource()),shape=keep(ctx.createBiquadFilter()),gain=keep(ctx.createGain());
      source.buffer=noiseBuffer(ctx,color);source.loop=true;
      shape.type=type;shape.frequency.value=from;shape.Q.value=q;gain.gain.value=level;
      source.connect(shape);shape.connect(gain);gain.connect(output);
      source.start(at,random()*source.buffer.duration);sources.push(source);
      // Slow oscillators move loudness and colour, so the loop is not heard as one.
      for(const[depth,rate,param]of[[level*sway,swayRate,gain.gain],[from*drift,driftRate,shape.frequency]]){
        if(!depth)continue;
        const lfo=keep(ctx.createOscillator()),amount=keep(ctx.createGain());
        lfo.frequency.value=rate*(.85+random()*.3);amount.gain.value=depth;
        lfo.connect(amount);amount.connect(param);lfo.start(at);sources.push(lfo);
      }
    }
    if(map==='tidal'){
      layer({type:'bandpass',from:480,q:.6,level:.05,sway:.45,swayRate:.09,drift:.35,driftRate:.06});
      layer({color:'white',type:'bandpass',from:2600,q:.6,level:.017,sway:.7,swayRate:.13,drift:.25,driftRate:.05});
    }else if(map==='glass'){
      layer({from:300,level:.009,sway:.35,swayRate:.07});
      layer({color:'white',type:'bandpass',from:5200,q:5,level:.026,sway:.55,swayRate:.17,drift:.05,driftRate:.11});
    }else{
      layer({from:170,level:.03,sway:.4,swayRate:.06});
      layer({type:'bandpass',from:430,q:5,level:.1,sway:.75,swayRate:.085,drift:.38,driftRate:.047});
      layer({type:'bandpass',from:760,q:8,level:.09,sway:.85,swayRate:.061,drift:.25,driftRate:.036});
    }
    return{output,nodes,sources};
  }
  // Returns the voice (or null) and the pause before the next one, in seconds.
  function ambienceEvent(ctx,at,map,random,destination){
    const between=(low,high)=>low+(high-low)*random();
    if(map==='ember')return{voice:null,wait:Infinity};
    const voice=createVoice(ctx,at,random);
    voice.tune=between(.92,1.09);
    if(map==='tidal'){
      const notes=2+Math.floor(random()*4),base=between(2500,3700),rising=random()<.5;
      let delay=0;
      for(let i=0;i<notes;i++){
        const length=between(.06,.13),pitch=base*between(.92,1.12);
        voice.tone({delay,from:pitch*(rising?.82:1.16),to:pitch,duration:length,attack:.012,level:.3,
          fm:{hertz:between(24,40),depth:90,sustain:.8}});
        delay+=length+between(.03,.11);
      }
    }else{
      const chirps=3+Math.floor(random()*4),pitch=between(4100,4700);
      for(let i=0;i<chirps;i++)voice.tone({delay:i*.36,from:pitch,duration:.2,attack:.02,hold:.09,level:.16,
        tremolo:{rate:between(38,46),depth:1,type:'triangle'}});
    }
    voice.output.gain.value=between(.05,.12)*(map==='glass'?1.5:1);
    let tail=voice.output;
    if(ctx.createStereoPanner){
      const panner=ctx.createStereoPanner();panner.pan.value=between(-.8,.8);
      voice.nodes.push(panner);tail.connect(panner);tail=panner;
    }
    tail.connect(destination);
    return{voice,wait:voice.end-at+(map==='tidal'?between(3.5,10):between(1.2,4))};
  }

  // --------------------------------------------------------- live playback --
  let ctx=null,buses=null,volume=1,wantedAmbience=null,ambience=null,resumeAskedAt=-Infinity;
  let voices=[];
  const lastPlayed=new Map();
  const counters={played:0,limited:0,far:0,stolen:0};
  const clock=()=>performance.now();
  const hidden=()=>typeof document!=='undefined'&&document.hidden;

  function releaseWhenDone(voice){
    let left=voice.sources.length;
    for(const source of voice.sources)source.onended=()=>{
      if(--left<=0){voice.release();voices=voices.filter(other=>other!==voice)}
    };
  }
  // onended is the normal path; this catches anything it missed.
  function sweepVoices(){
    const now=ctx.currentTime;
    if(!voices.some(voice=>voice.end+.25<now))return;
    voices=voices.filter(voice=>{if(voice.end+.25>=now)return true;voice.release();return false});
  }
  function steal(voice){
    const now=ctx.currentTime;
    voice.stolen=true;counters.stolen++;
    voice.output.gain.setTargetAtTime(0,now,.006);
    for(const source of voice.sources)try{source.stop(now+.045)}catch{}
    voice.end=Math.min(voice.end,now+.045);
  }
  function canPlay(){
    if(!ctx||volume<=0||hidden())return false;
    // A fresh context needs a moment to start; sounds from that same gesture
    // still count. Otherwise a stopped clock would pile sounds up.
    return ctx.state==='running'||(ctx.state==='suspended'&&clock()-resumeAskedAt<400);
  }
  function ensureGraph(){if(!buses)buses=buildMaster(ctx,volume)}
  function syncRunning(){
    if(!ctx||ctx.state==='closed')return;
    if(hidden()||volume<=0){
      stopAmbienceTimer();
      // Also before it reports running: a new context may start by itself.
      ctx.suspend().catch(()=>{});
      return;
    }
    if(ctx.state!=='running'){resumeAskedAt=clock();ctx.resume().then(syncAmbience).catch(()=>{})}
    else syncAmbience();
  }

  function stopAmbienceTimer(){if(ambience){clearTimeout(ambience.timer);ambience.timer=0}}
  function startAmbienceTimer(seconds){
    const current=ambience;
    if(!current||current.timer||!Number.isFinite(seconds))return;
    current.timer=setTimeout(guard(()=>{
      current.timer=0;
      if(ambience!==current||!canPlay())return;
      const{voice,wait}=ambienceEvent(ctx,ctx.currentTime+.02,current.map,Math.random,current.bed.output);
      if(voice){voice.ambient=true;voices.push(voice);releaseWhenDone(voice)}
      startAmbienceTimer(wait);
    }),seconds*1000);
  }
  function dropAmbience(){
    if(!ambience)return;
    const{bed}=ambience,now=ctx.currentTime;
    stopAmbienceTimer();ambience=null;
    bed.output.gain.setTargetAtTime(0,now,AMBIENCE_FADE);
    let left=bed.sources.length;
    for(const source of bed.sources){
      source.onended=()=>{if(--left<=0)for(const node of bed.nodes)try{node.disconnect()}catch{}};
      source.stop(now+AMBIENCE_FADE*8);
    }
  }
  function syncAmbience(){
    if(!ctx||hidden()||volume<=0||ctx.state!=='running')return;
    ensureGraph();
    if(ambience&&ambience.map!==wantedAmbience)dropAmbience();
    if(!wantedAmbience)return;
    if(!ambience){
      const now=ctx.currentTime,bed=ambienceBed(ctx,now,wantedAmbience,Math.random);
      bed.output.gain.setValueAtTime(0,now);bed.output.gain.setTargetAtTime(1,now,AMBIENCE_FADE);
      bed.output.connect(buses.mix);
      ambience={map:wantedAmbience,bed,timer:0};
    }
    startAmbienceTimer(wantedAmbience==='ember'?Infinity:1.5+Math.random()*3);
  }

  function guard(action){return(...args)=>{try{return action(...args)}catch{return undefined}}}

  function openDevice(){
    const Context=window.AudioContext||window.webkitAudioContext;
    if(!Context)return false;
    ctx=new Context({latencyHint:'interactive'});buses=null;ambience=null;voices=[];
    return true;
  }
  // Opening the sound device can hold the page up for more than a second. Loading
  // a silent clip makes the browser start its sound service in the background, and
  // then the device opens at once. Nothing sounds before unlock().
  const SILENCE='data:audio/wav;base64,UklGRkYDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSIDAACA'+'gICA'.repeat(267);
  let warmer=null;
  const prepare=guard(()=>{
    if(ctx||warmer||volume<=0)return;
    warmer=new Audio();warmer.muted=true;warmer.preload='auto';
    warmer.addEventListener('canplaythrough',guard(()=>{
      if(!ctx&&openDevice())ctx.suspend().catch(()=>{});
      warmer.removeAttribute('src');warmer.load();
    }),{once:true});
    warmer.src=SILENCE;
  });
  let watchingPage=false;
  const unlock=guard(()=>{
    if((!ctx||ctx.state==='closed')&&!openDevice())return;
    if(!watchingPage&&typeof document!=='undefined'){
      watchingPage=true;document.addEventListener('visibilitychange',guard(syncRunning));
    }
    syncRunning();
  });
  const setVolume=guard(value=>{
    const next=Number(value);
    if(!Number.isFinite(next))return;
    volume=clamp(next,0,1);
    if(!ctx)return;
    if(buses)buses.master.gain.setTargetAtTime(volume,ctx.currentTime,.02);
    syncRunning();
  });
  const setListener=guard((x,y)=>{
    if(!finite(x)||!finite(y))return;
    listener.x=x;listener.y=y;listener.known=true;
  });
  const setAmbience=guard(map=>{
    const next=['tidal','glass','ember'].includes(map)?map:null;
    if(next===wantedAmbience)return;
    wantedAmbience=next;syncAmbience();
  });
  const play=guard((name,options)=>{
    if(!canPlay())return;
    const settings=options||{},sound=resolveSound(name,settings);
    if(!sound)return;
    const place=placement(settings);
    if(!place){counters.far++;return}
    sweepVoices();
    // Own and foreign sounds are limited apart: a distant gun must never
    // swallow the player's own shot.
    const now=clock(),lane=sound.group+(settings.own?':own':''),previous=lastPlayed.get(lane);
    if(previous&&now-previous.at<sound.gap&&place.gain<previous.gain*1.8){counters.limited++;return}
    const live=voices.filter(voice=>!voice.stolen&&!voice.ambient);
    const quietest=list=>list.reduce((worst,voice)=>
      voice.rank<worst.rank||(voice.rank===worst.rank&&voice.level<worst.level*.8)?voice:worst);
    const lanePeers=live.filter(voice=>voice.lane===lane),keyPeers=live.filter(voice=>voice.key===sound.key);
    const level=sound.rule.level*place.gain;
    let victim=null;
    if(lanePeers.length>=sound.max)victim=quietest(lanePeers);
    else if(keyPeers.length>=sound.rule.max)victim=quietest(keyPeers);
    else if(live.length>=MAX_VOICES)victim=quietest(live);
    if(victim){
      if(!settings.own&&(victim.rank>sound.rule.rank||victim.level>level*1.6)){counters.limited++;return}
      steal(victim);
    }
    lastPlayed.set(lane,{at:now,gain:place.gain});
    ensureGraph();
    const voice=buildVoice(ctx,ctx.currentTime+.002,sound,settings,place,Math.random,buses);
    voice.lane=lane;voice.key=sound.key;voice.rank=sound.rule.rank;
    voices.push(voice);releaseWhenDone(voice);counters.played++;
  });

  // -------------------------------------------------------------- testing ---
  // Renders through the same recipes, placement and master as live playback,
  // without rate limits. Resolves to null when the name is unknown or audio is
  // unavailable. Also accepts:
  //   name = [{name, opts, at}]   a mix, `at` in seconds
  //   name = 'ambience'           opts {map, duration}
  //   opts.seed                   repeatable variation
  //   opts.dry                    skip compressor and limiter
  async function renderOffline(name,options={},sampleRate=44100){
    const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
    if(!Offline)return null;
    const settings=options||{},random=finite(settings.seed)?seeded(settings.seed):Math.random;
    const mix=Array.isArray(name)?name:[{name,opts:settings,at:0}],isAmbience=name==='ambience';
    const lead=.25;   // Lets the compressor settle; cut off again below.
    const length=isAmbience?clamp(settings.duration||6,.5,60):4+Math.max(0,...mix.map(item=>item.at||0));
    const offline=new Offline(2,Math.ceil((lead+length)*sampleRate),sampleRate);
    const target=settings.dry?{mix:offline.destination,direct:offline.destination}:buildMaster(offline,1);
    let end=0;
    if(isAmbience){
      const map=settings.map||'tidal',bed=ambienceBed(offline,lead,map,random);
      bed.output.connect(target.mix);end=length;
      for(let at=1;at<length;){const event=ambienceEvent(offline,lead+at,map,random,bed.output);at+=event.wait}
    }else for(const item of mix){
      const opts=item.opts||{},sound=resolveSound(item.name,opts),place=sound&&placement(opts);
      if(!place)continue;
      end=Math.max(end,buildVoice(offline,lead+(item.at||0),sound,opts,place,random,target).end-lead);
    }
    if(!end)return null;
    const full=await offline.startRendering();
    // Keep 60 ms after the last source so a clipped ending would be visible.
    const skip=Math.round(lead*sampleRate);
    const frames=Math.min(full.length-skip,Math.ceil((isAmbience?end:end+.06)*sampleRate));
    const trimmed=offline.createBuffer(2,frames,sampleRate);
    for(let channel=0;channel<2;channel++)trimmed.copyToChannel(full.getChannelData(channel).subarray(skip,skip+frames),channel);
    return trimmed;
  }

  window.MorrowAudio={
    prepare,unlock,setVolume,setListener,play,setAmbience,
    _render:(name,options,sampleRate)=>renderOffline(name,options,sampleRate).catch(()=>null),
    _stats:()=>({...counters,active:voices.filter(voice=>!voice.ambient).length,ambience:ambience?ambience.map:null,
      state:ctx?ctx.state:null}),
    _names:Object.keys(RULES),
    _weapons:WEAPONS.slice(),
  };
})();
