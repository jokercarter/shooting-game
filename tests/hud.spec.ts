import {test,expect,Page} from '@playwright/test';

// Layout contract of the combat HUD and the lobby. The match socket is mocked, so
// every state below is exact and nothing depends on bots, luck or timing.
const SIZES=[[1920,1080],[1440,1000],[1280,800],[800,600],[844,390],[390,844]] as const;
// Small phones, phones whose browser keeps its bars, little windows, and laptops.
const SIDEWAYS=[[568,320],[800,280],[480,320]] as const,UPRIGHT=[[320,568],[375,553],[600,481],[640,560]] as const,LOW=[[800,600],[1024,600],[1366,620],[1920,660]] as const,OTHER_FONTS=[[568,320],[480,320],[320,568],[600,481]] as const;
const WEAPONS:Record<string,[string,string,number]>={
  pulse:['Pulse Needle','1',-1],lobber:['Cinder Arc','2',1],flame:['Ember Reach','3',50],rotary:['Thorn Wheel','4',50],
  flare:['Comet Driver','5',1],prism:['Prism Thread','6',999999],seeker:['Morrow Seeker','7',1],cursor:['Wayfinder','8',1],
  scatter:['Shard Bloom','0',5],rapid_flare:['Comet Swarm','N',8],rapid_lobber:['Cinder Rain','M',8],
  healing_wave:['Heartroot Beam','H',40],energy_sniper:['Aurora Lance','J',14],bug:['Mite Bloom','L',1],
};
const ammo=(mag:number,reserve:number,reload_remaining=0)=>({mag,reserve,reload_remaining});
const pilot=(patch:any={})=>({
  id:'local',name:'Pilot',x:1500,y:1000,angle:0,hue:'#73e5ce',skin:'wayfinder',hp:100,max_hp:100,armor:40,max_armor:100,energy:80,
  weapon:'pulse',switch_remaining:0,owned_weapons:['pulse','rotary','flare','scatter'],
  ammo:Object.fromEntries(Object.entries(WEAPONS).map(([key,[,,clip]])=>[key,ammo(clip,clip<0?-1:12)])),
  upgrades:{},stat_points:0,level:3,xp:170,xp_start:140,xp_to_next:90,score:300,kills:3,deaths:1,dead:false,is_bot:false,...patch,
});
const rivals=(count:number)=>Array.from({length:count},(_,index)=>pilot({
  id:'rival'+index,name:'Rival number '+(index+1),x:200+index*60,y:200,hue:'#f38b67',is_bot:index%2===0,score:900-index*40}));
// A full rack, long numbers and an armoured hull: the widest the HUD ever gets.
const CROWDED={hp:214,max_hp:260,score:128450,kills:214,deaths:109,level:28,xp:9020,xp_start:8800,xp_to_next:1240,weapon:'rotary',owned_weapons:Object.keys(WEAPONS)};
const FEED=['Rival number 1 tagged out Pilot','Rival number 2: meet me at the north bridge, I have spare armor','Rival number 3 picked up Comet Driver','Pilot tagged out Rival number 4','Rival number 5 reached level 4'];

async function enter(page:Page,query=''){
  const definitions=await (await page.request.get('/api/arena/maps')).json();
  const maps=Object.fromEntries(definitions.map(({id,...definition}:any)=>[id,definition]));
  const weapons=Object.fromEntries(Object.entries(WEAPONS).map(([key,[name,slot,clip]])=>[key,{name,slot,clip,kind:'bolt',damage:28,reload:3,color:'#8de36c'}]));
  let server:any,feedId=0;const heard:any[]=[];
  const state=(patch:any={},extra:any={},crowd=5)=>({type:'state',room:'HUDLAB',mode:'normal',mode_name:'Free-for-All',map:'tidal',round_number:1,round_elapsed:75,round_remaining:405,
    capacity:20,state_interval_ms:50,projectiles:[],winner:null,feed:[],players:[pilot(patch),...rivals(crowd)],...extra});
  await page.addInitScript(()=>localStorage.setItem('morrow-fields-guide-v1','done'));
  await page.routeWebSocket(/\/arena\/ws(\?.*)?$/,socket=>{
    server=socket;
    socket.onMessage(raw=>{
      const message=JSON.parse(String(raw));heard.push(message);
      if(message.type==='join')socket.send(JSON.stringify({...state(),type:'welcome',id:message.spectator?'watcher':'local',spectator:message.spectator,maps,weapons}));
    });
  });
  await page.goto('/arena/'+query);
  return {
    heard,
    join:async()=>{await page.getByRole('button',{name:'Enter the arena'}).click();await expect(page.getByText('LIVE FRONTIER',{exact:true})).toBeVisible()},
    send:(patch:any={},extra:any={},crowd=5)=>server.send(JSON.stringify(state(patch,extra,crowd))),
    // Feed lines expire after a few seconds, so each measurement brings its own.
    feed:()=>FEED.map(content=>({id:++feedId,content})),
  };
}

const HUD='.tally,#copy-room,.feed-item,#chat,.vitals,.match-state,#settings,#restart,.minimap-panel,.upgrade-box,.weapon-readout,.weapon-slot,.ability,.ability>kbd,#replay-controls,.toast.show,#death-banner';
/** Put up the longest toast there is and keep it up. */
const holdToast=(page:Page)=>page.locator('#toast').evaluate(toast=>{
  const longest='Send a friend the invite link to start the duel',hold=()=>{if(toast.textContent!==longest)toast.textContent=longest;if(!toast.classList.contains('show'))toast.classList.add('show')};
  hold();new MutationObserver(hold).observe(toast,{attributes:true,childList:true,characterData:true,subtree:true});
});
/** Geometry of the visible elements: which pairs touch, what leaves the window, what covers the middle 70%.
    What a clipping panel hides or cuts in half is listed; a line of news may wait outside. */
function layout(page:Page,selector=HUD){
  return page.evaluate(async selector=>{
    // Entrances take a fraction of a second; measure where things come to rest.
    await Promise.all(document.getAnimations().filter(motion=>Number(motion.effect?.getComputedTiming().endTime)<1000).map(motion=>motion.finished.catch(()=>null)));
    const shown=[...document.querySelectorAll<HTMLElement>(selector)].filter(element=>element.checkVisibility({visibilityProperty:true}));
    const cut:string[]=[],boxes=shown.flatMap(element=>{
      const whole=element.getBoundingClientRect(),label=element.id||element.className||element.tagName;
      let {left,top,right,bottom}=whole;
      for(let panel=element.parentElement;panel&&!panel.matches('.arena-frame,body');panel=panel.parentElement){
        if(getComputedStyle(panel).overflow==='visible')continue;
        const edge=panel.getBoundingClientRect();left=Math.max(left,edge.left);top=Math.max(top,edge.top);right=Math.min(right,edge.right);bottom=Math.min(bottom,edge.bottom);
      }
      if(right-left<1||bottom-top<1){if(!element.matches('.feed-item'))cut.push(label+' hidden');return []}
      if(right-left<whole.width-1.5||bottom-top<whole.height-1.5)cut.push(label);
      return [{element,label,box:{left,top,right,bottom}}];
    });
    const touching:string[]=[],outside:string[]=[];
    boxes.forEach((a,index)=>{
      if(a.box.left<-1||a.box.top<-1||a.box.right>innerWidth+1||a.box.bottom>innerHeight+1)outside.push(a.label);
      for(const b of boxes.slice(index+1)){
        if(a.element.contains(b.element)||b.element.contains(a.element))continue;
        const width=Math.min(a.box.right,b.box.right)-Math.max(a.box.left,b.box.left),height=Math.min(a.box.bottom,b.box.bottom)-Math.max(a.box.top,b.box.top);
        if(width>1&&height>1)touching.push(a.label+' × '+b.label);
      }
    });
    let covered=0,points=0;
    for(let y=innerHeight*.15;y<innerHeight*.85;y+=6)for(let x=innerWidth*.15;x<innerWidth*.85;x+=6){
      points+=1;if(boxes.some(({box})=>x>=box.left&&x<box.right&&y>=box.top&&y<box.bottom))covered+=1;
    }
    return {touching,outside,cut,centre:covered/points*100,count:boxes.length};
  },selector);
}

test('HUD groups never overlap and leave the middle of the field open',async({page})=>{
  const match=await enter(page);await match.join();
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});
    for(const [name,patch,crowd] of [['calm',{},5],['crowded',CROWDED,19]] as const){
      match.send(patch,{feed:match.feed()},crowd);
      await expect(page.locator('.feed-item')).not.toHaveCount(0);
      await expect(page.locator('#score')).toHaveText(name==='calm'?'0300':'128450');
      await expect(page.locator('.weapon-slot')).toHaveCount(name==='calm'?4:14);
      const found=await layout(page),where=`${name} at ${width}x${height}`;
      expect(found.count,where).toBeGreaterThan(12);
      expect(found.touching,where).toEqual([]);
      expect(found.outside,where).toEqual([]);
      // Desktop keeps the middle clear outright. On a small window the feed, a
      // toast and a full rack may reach into its rim.
      const limit=width>=1280?.5:width>600&&height>480?10:30;
      expect(found.centre,where).toBeLessThanOrEqual(limit);
      await page.locator('#feed').evaluate(feed=>feed.replaceChildren());
    }
  }
});

// Fourteen weapons, points to spend, a toast, news and the death banner, all at once and in very little room.
for(const [way,sizes] of [['sideways',SIDEWAYS],['upright or square',UPRIGHT],['wide but low, with the largest map',LOW],['with the wider fonts of other devices',OTHER_FONTS]] as const)test(`nothing runs into anything else in a small window, ${way}`,async({page})=>{
  // Only the page is measured here, so the field itself is not painted.
  await page.addInitScript(()=>{for(const paint of ['drawImage','fill','fillRect','stroke'] as const)CanvasRenderingContext2D.prototype[paint]=()=>{}});
  // The page is drawn for fonts that only Windows has.
  if(sizes===OTHER_FONTS)await page.route('**/arena/game.css**',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace(/(--font-(?:ui|num)):[^;]*;/g,'$1:Verdana,"DejaVu Sans",sans-serif;')});
  });
  const match=await enter(page);await match.join();await holdToast(page);
  if(sizes===LOW)await page.locator('#option-minimap-scale').evaluate((input:HTMLInputElement)=>{input.value='1.4';input.dispatchEvent(new Event('change',{bubbles:true}))});
  const down={hp:0,dead:true,respawn_in:3,death_feedback:{id:1,cause:'combat',killer:'Nightwatch Captain',weapon:'seeker'}};
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    for(const [stat_points,dead] of [[0,false],[2,false],[2,true]] as const){
      const where=`${stat_points} points${dead?' and down':''} at ${width}x${height}`;
      match.send({...CROWDED,stat_points,...(dead?down:{})},{feed:match.feed()},19);
      await expect(page.locator('.feed-item')).not.toHaveCount(0);
      await expect(page.locator('.weapon-slot')).toHaveCount(14);
      await expect(page.locator('#death-banner'))[dead?'toBeVisible':'toBeHidden']();
      // The banner may take the place of what is of no use while down, never of the stat list.
      await expect(page.locator('.ability-stack'),where)[dead&&sizes!==LOW?'toBeHidden':'toBeVisible']();
      await expect(page.locator('#confirm-upgrade'))[stat_points?'toBeEnabled':'toBeDisabled']();
      const found=await layout(page,HUD+',[data-upgrade]'+(stat_points?',#confirm-upgrade':''));
      expect({touching:found.touching,outside:found.outside,cut:found.cut},where).toEqual({touching:[],outside:[],cut:[]});
      expect(await page.locator('.upgrade-box,#confirm-upgrade,[data-upgrade],.tally,.vitals,.match-state').evaluateAll(parts=>parts
        .filter(part=>part.checkVisibility({visibilityProperty:true})&&(part.scrollWidth>part.clientWidth+1||part.scrollHeight>part.clientHeight+1)).map(part=>part.id||part.className||part.textContent)),`too tight, ${where}`).toEqual([]);
      await page.locator('#feed').evaluate(feed=>feed.replaceChildren());
    }
    // Every setting is there, at most further down.
    await page.locator('#settings').click();
    const options=page.locator('#options-panel'),last=page.locator('#review-guide');
    await last.scrollIntoViewIfNeeded();await expect(last).toBeInViewport({ratio:1});
    expect(await options.evaluate(element=>element.scrollWidth-element.clientWidth),`settings off to the side at ${width}x${height}`).toBeLessThanOrEqual(0);
    await page.locator('#settings').click();
  }
});

test('a pilot at the edge of the map is never under a phone panel',async({page})=>{
  const match=await enter(page,'?test-reconnect');await match.join();
  for(const [width,height] of [[390,844],[844,390],[320,568],[568,320],[480,320]] as const){
    await page.setViewportSize({width,height});
    for(const [x,y] of [[110,108],[1500,108],[2890,108],[110,1892],[1500,1892],[2890,1892]] as const){
      match.send({...CROWDED,x,y});await expect(page.locator('.weapon-slot')).toHaveCount(14);
      const covered=await page.evaluate(async([x,y])=>{
        const project=(window as any).__morrowTestProject;
        for(let still=0,last=NaN;still<6;){
          await new Promise(requestAnimationFrame);
          const now=project(x,y).x+project(x,y).y;still=Math.abs(now-last)<.1?still+1:0;last=now;
        }
        const head=project(x-14,y-40),feet=project(x+14,y+8);
        const panels=[...document.querySelectorAll<HTMLElement>('.tally,#copy-room,.vitals,.match-state,#settings,#restart,.minimap-panel,.upgrade-box,.weapon-readout,.weapon-slot,.ability')]
          .filter(panel=>panel.checkVisibility({visibilityProperty:true}))
          .filter(panel=>{const box=panel.getBoundingClientRect();return box.left<feet.x&&box.right>head.x&&box.top<feet.y&&box.bottom>head.y});
        return [...panels.map(panel=>panel.id||panel.className),...head.inside&&feet.inside?[]:['outside the window']];
      },[x,y]);
      expect(covered,`pilot at ${x},${y} in ${width}x${height}`).toEqual([]);
    }
  }
});

test('a second thumb presses HUD buttons while the first one walks',async({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true}),page=await context.newPage();
  const match=await enter(page);await match.join();
  await expect(page.locator('.weapon-slot')).toHaveCount(4);
  const cdp=await context.newCDPSession(page),thumb={x:80,y:420,id:1},walking={...thumb,x:130};
  const touch=(type:'touchStart'|'touchMove'|'touchEnd',touchPoints:any[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  const heard=(type:string)=>match.heard.filter(message=>message.type===type);
  await touch('touchStart',[thumb]);await touch('touchMove',[walking]);
  const down=[walking];
  for(const selector of ['[data-ability="dash"]','.weapon-slot[data-weapon="rotary"]']){
    const box=(await page.locator(selector).boundingBox())!;
    down.push({x:box.x+box.width/2,y:box.y+box.height/2,id:down.length+1});
    await touch('touchStart',down);
  }
  await expect.poll(()=>heard('weapon').map(message=>message.weapon)).toEqual(['rotary']);
  expect(heard('ability').map(message=>message.ability)).toEqual(['dash']);
  expect(heard('input').at(-1).x).toBeGreaterThan(.5);
  await touch('touchEnd',[]);
  await expect.poll(()=>heard('input').at(-1).x).toBe(0);
  await context.close();
});

test('an empty duel says that it waits for a second pilot',async({page})=>{
  const match=await enter(page);await match.join();
  match.send({},{mode:'duel',capacity:2},0);
  await expect(page.locator('#state-label')).toHaveText('WAITING FOR RIVAL');
  match.send({},{mode:'duel',capacity:2},1);
  await expect(page.locator('#state-label')).toHaveText('LIVE FRONTIER');
  await expect(page.locator('#toast')).toHaveText('Your rival is here');
  match.send({},{mode:'duel',capacity:2,winner:'local'},0);
  await expect(page.locator('#state-label')).toHaveText('MATCH COMPLETE');
});

test('the labels that used to be covered are readable again',async({page})=>{
  const match=await enter(page);await match.join();match.send();
  const parts='.match-state>*,.topbar-actions>*,.vitals>*,.tally>*,#copy-room,.minimap-heading>*,#mini-map,.game-footer span,.brand';
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});
    const found=await layout(page,parts);
    expect(found.touching,`${width}x${height}`).toEqual([]);
    expect(found.outside,`${width}x${height}`).toEqual([]);
  }
  await expect(page.locator('.health-label')).toBeVisible();
  await expect(page.locator('.tally small')).toHaveText('3 kills · 1 downs');
});

test('stat points fold into a strip until there is something to spend',async({page})=>{
  const match=await enter(page);await match.join();
  const box=page.locator('.upgrade-box'),confirm=page.locator('#confirm-upgrade');
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});
    match.send({upgrades:{vitality:2}});
    await expect(confirm).toBeHidden();
    expect((await box.boundingBox())!.height,`strip at ${width}x${height}`).toBeLessThan(42);
    await page.locator('[data-upgrade="swift"]').click();
    await expect(page.locator('[data-upgrade="swift"]')).toHaveAttribute('aria-pressed','true');
    match.send({upgrades:{vitality:2},stat_points:2});
    await expect(confirm).toBeEnabled();
    await expect(confirm).toBeInViewport({ratio:1});
    for(const button of await page.locator('[data-upgrade]').all())await expect(button).toBeInViewport({ratio:.99});
    const found=await layout(page,HUD+',[data-upgrade],#confirm-upgrade');
    expect(found.touching,`open at ${width}x${height}`).toEqual([]);
    expect(await box.evaluate(element=>[element.scrollWidth-element.clientWidth,element.scrollHeight-element.clientHeight]),`cut at ${width}x${height}`).toEqual([0,0]);
  }
  await expect(page.locator('#upgrade-points')).toContainText('Stat points 2');
  await expect(page.locator('#upgrade-points')).toHaveAttribute('data-points','2');
});

test('weapon slots tell ready, switching, reloading and dry apart',async({page})=>{
  const match=await enter(page);await match.join();
  const slot=(key:string)=>page.locator(`[data-weapon="${key}"]`),status=page.locator('#reload-status');
  const base=pilot().ammo;
  match.send();
  await expect(slot('pulse')).toHaveClass(/active/);
  await expect(status).toBeHidden();
  match.send({weapon:'rotary',switch_remaining:.3});
  await expect(slot('rotary')).toHaveClass(/switching/);
  await expect(slot('rotary')).toHaveCSS('border-top-style','dashed');
  match.send({weapon:'rotary',ammo:{...base,rotary:ammo(0,62,1.5)}});
  await expect(slot('rotary')).toHaveClass(/reloading/);
  await expect(status).toBeVisible();
  await expect(page.locator('#weapon-info')).toBeHidden();
  const fill=await slot('rotary').evaluate(element=>parseFloat(getComputedStyle(element,'::before').height)/element.clientHeight);
  expect(fill).toBeGreaterThan(.35);expect(fill).toBeLessThan(.65);
  match.send({weapon:'flare',owned_weapons:['pulse','flare','prism'],ammo:{...base,flare:ammo(0,0)}});
  await expect(slot('flare')).toHaveAttribute('data-stock','empty');
  await expect(slot('pulse')).not.toHaveAttribute('data-stock','empty');
  await expect(status).toHaveClass(/empty/);
  // A magazine that never empties is shown as ∞, not as its 999999 rounds.
  const shown=(key:string)=>slot(key).locator('.weapon-ammo').evaluate((label:HTMLElement)=>[label.dataset.now??label.textContent,label.dataset.reserve].filter(Boolean).join('/'));
  await expect.poll(()=>shown('prism')).toBe('∞');
  expect(await shown('flare')).toBe('0/0');
});

test('health reads at a glance and warns when it runs low',async({page})=>{
  const match=await enter(page);await match.join();
  const frame=page.locator('.arena-frame'),number=page.locator('#health-number'),rim=page.locator('.low-health');
  match.send({hp:94.60000000000002});
  await expect(number).toHaveAttribute('data-now','95');
  await expect(frame).toHaveAttribute('data-health','steady');
  await expect(rim).toHaveCSS('opacity','0');
  match.send({hp:26});
  await expect(frame).toHaveAttribute('data-health','low');
  await expect(number).toHaveText('26 / 100');
  await expect.poll(()=>rim.evaluate(element=>Number(getComputedStyle(element).opacity))).toBeGreaterThan(.5);
  // The trailing ghost holds the old length for a moment, then settles on the new one.
  await expect.poll(()=>page.locator('.vitals').evaluate(element=>(element as HTMLElement).style.getPropertyValue('--ghost'))).toBe('26%');
  match.send({hp:9});
  await expect(frame).toHaveAttribute('data-health','critical');
  // Only the pulse counts: a fast machine looks while the rim is still fading in.
  const pulses=(low=false)=>rim.evaluate((element,low)=>{document.body.classList.toggle('low-effects',low);return element.getAnimations().filter(motion=>motion instanceof CSSAnimation).length},low);
  expect(await pulses()).toBe(1);
  // Low effects and the system setting both keep the warning and hold it still.
  expect(await pulses(true)).toBe(0);expect(await pulses()).toBe(1);
  await page.emulateMedia({reducedMotion:'reduce'});
  expect(await pulses()).toBe(0);
  await expect(rim).toHaveCSS('opacity','1');
});

test('shield and repair count down until they work again',async({page})=>{
  // The game itself keeps the count, so it does not take hud.js.
  await page.route('**/arena/hud.js**',route=>route.abort());
  const match=await enter(page,'?test-reconnect');await match.join();
  const [shield,repair]=['shield','repair'].map(name=>page.locator(`[data-ability="${name}"]`));
  const shows=(tile:typeof shield)=>tile.evaluate(element=>({number:/\d+/.exec(getComputedStyle(element,'::after').content)?.[0]??null,bar:(element.querySelector('.cooldown i') as HTMLElement).style.width}));
  match.send({abilities:{shield:[7.3,.087],repair:[0,1]}});
  await expect(shield).toHaveAttribute('data-wait','8');
  expect(await shows(shield)).toEqual({number:'8',bar:'8%'});expect(await shows(repair)).toEqual({number:null,bar:'100%'});
  match.send({abilities:{shield:[.4,.95],repair:[10,.5]}});
  await expect(repair).toHaveAttribute('data-wait','10');
  expect(await shows(shield)).toEqual({number:'1',bar:'94%'});expect(await shows(repair)).toEqual({number:'10',bar:'50%'});
  match.send({abilities:{shield:[0,1],repair:[0,1]}});
  await expect(repair).not.toHaveAttribute('data-wait');
  expect(await shows(shield)).toEqual({number:null,bar:'100%'});
  // Rooms of eight and more share one public state; what is yours comes separately.
  const shared={abilities:null,energy:null,owned_weapons:[],upgrades:null,ammo:null};
  match.send(shared,{},8);
  await expect(page.locator('.score-row')).toHaveCount(9);
  await page.evaluate(own=>(window as any).__morrowTestHandle({type:'private',player:own}),pilot({abilities:{shield:[23,.303],repair:[0,1]}}));
  await expect(shield).toHaveAttribute('data-wait','23');
  match.send(shared,{},9);
  await expect(page.locator('.score-row')).toHaveCount(10);
  await expect(shield).toHaveAttribute('data-wait','23');
  // Leaving the match leaves no old count behind.
  await page.locator('#restart').click();
  await expect(shield).not.toHaveAttribute('data-wait');
});

test('a shot that ends at the muzzle is still seen, heard and counted',async({page})=>{
  const match=await enter(page,'?test-reconnect');await match.join();
  await page.evaluate(()=>{
    const view=window as any,sounds=view.MorrowAudio;view.__heard=[];
    view.MorrowAudio=new Proxy(sounds,{get:(from,name)=>name==='play'?(sound:string,options:any={})=>{view.__heard.push((options.own?'own ':'')+sound)}:typeof from[name]==='function'?from[name].bind(from):from[name]});
  });
  // One message, handled in one go: what it set off can be read before the next frame.
  const handle=(extra:any)=>page.evaluate(extra=>{
    const view=window as any;view.__heard.length=0;view.__morrowTestClear();view.__morrowTestHandle(extra);
    const {muzzles,recoil,brief,rings,hit_confirm}=view.__morrowTestRenderState();
    return {heard:[...view.__heard],muzzles:muzzles.map((flash:any)=>flash.kind),recoil,brief,rings,hit:hit_confirm};
  },{type:'state',room:'HUDLAB',mode:'normal',map:'tidal',round_number:1,round_elapsed:75,round_remaining:405,capacity:20,state_interval_ms:50,projectiles:[],winner:null,feed:[],...extra});
  const duel=(hp:number)=>[pilot(),pilot({id:'rival',name:'Rival',x:1545,y:1000,hp})];
  const shot={id:900,owner:'local',weapon:'pulse',kind:'bolt',color:'#8de36c',x:1540,y:1000,vx:450,vy:0,age:0,total_life:3,damage:28,blast:0,hits:[]};
  await handle({players:duel(100)});
  // Into a wall.
  expect(await handle({players:duel(100),spent:[shot]})).toMatchObject({heard:['own shot','impact'],muzzles:['pulse'],recoil:['local'],brief:1,hit:0});
  // The next state has nothing to add.
  expect(await handle({players:duel(100),spent:[]})).toMatchObject({heard:[],muzzles:[]});
  // Into a rival. Several pellets are one trigger pull.
  const pellets=[901,902,903].map(id=>({...shot,id,weapon:'scatter',hits:['rival']}));
  const hit=await handle({players:duel(72),spent:pellets});
  expect(hit.muzzles).toEqual(['scatter']);expect(hit.heard.filter(sound=>sound==='own shot')).toHaveLength(1);
  expect(hit.heard).toContain('own hit');expect(hit.hit).toBe(1);
  // A rocket goes off at once.
  const blast=await handle({players:duel(72),spent:[{...shot,id:904,weapon:'flare',kind:'rocket',blast:69}]});
  expect(blast.heard).toEqual(expect.arrayContaining(['own shot','explosion']));expect(blast.rings).toBeGreaterThan(0);expect(blast.brief).toBe(0);
  // Somebody else takes the hit you were aiming for: no marker for you.
  await expect.poll(async()=>(await handle({players:duel(72)})).hit).toBe(0);
  await page.mouse.move(900,500);await page.mouse.down();
  const stolen=await handle({players:duel(40),spent:[{...shot,id:905,owner:'other',hits:['rival']}]});
  await page.mouse.up();
  expect(stolen.heard).toContain('shot');expect(stolen.heard).not.toContain('own hit');expect(stolen.hit).toBe(0);
});

// Every write lays the page out and paints it again, and a sliding width does so at
// each refresh of the screen. Together they once halved the frame rate on a laptop.
test('a HUD with nothing new to say is left alone',async({page})=>{
  const match=await enter(page);await match.join();match.send({energy:40});
  await expect(page.locator('.score-row')).toHaveCount(6);
  // The greeting comes and goes first, and the bars settle: half a second without a transition.
  await page.evaluate(async()=>{
    for(let still=performance.now();performance.now()-still<500;){
      await new Promise(requestAnimationFrame);
      if(document.querySelector('#toast.show')||document.getAnimations().some(motion=>motion instanceof CSSTransition))still=performance.now();
    }
  });
  const watch=page.evaluate(async()=>{
    const written:string[]=[],sliding=new Set<string>(),end=performance.now()+900;
    const watcher=new MutationObserver(records=>{for(const {target} of records){
      const element=target instanceof Element?target:target.parentElement!;
      if(!element.closest('.perf-label,#timer'))written.push(element.id||element.className);
    }});
    watcher.observe(document.querySelector('.arena-frame')!,{subtree:true,childList:true,characterData:true});
    while(performance.now()<end){
      await new Promise(requestAnimationFrame);
      for(const motion of document.getAnimations())if(motion instanceof CSSTransition)sliding.add(((motion.effect as KeyframeEffect).target as Element).id+' '+motion.transitionProperty);
    }
    watcher.disconnect();return {written:[...new Set(written)],sliding:[...sliding]};
  });
  // Energy keeps filling meanwhile, as it does in every match.
  for(let energy=41;energy<56;energy+=1){match.send({energy});await page.waitForTimeout(50)}
  expect(await watch).toEqual({written:[],sliding:[]});
  expect(await page.locator('#energy-fill').evaluate(element=>Number.parseFloat((element as HTMLElement).style.width))).toBe(55);
  // Real news still arrives everywhere at once.
  match.send({score:5000,kills:9});
  await expect(page.locator('.mini-row').first()).toContainText('5000');
  await expect(page.locator('.score-row.me b')).toHaveText('5000');
  await expect(page.locator('#kills')).toHaveText('9');
});

test('the HUD stays complete when hud.js does not load',async({page})=>{
  await page.route('**/arena/hud.js**',route=>route.abort());
  const match=await enter(page);await match.join();
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});const where=`${width}x${height}`;
    match.send({stat_points:2,hp:64,weapon:'rotary'});
    await expect(page.locator('#confirm-upgrade')).toBeInViewport({ratio:1});
    await expect(page.locator('#health-number')).toHaveText('64 / 100');
    for(const text of ['#health-number','#ammo','#upgrade-points','.weapon-ammo']){
      expect(await page.locator(text).first().evaluate(element=>parseFloat(getComputedStyle(element).fontSize)),text+' at '+where).toBeGreaterThanOrEqual(10);
    }
    const found=await layout(page);
    expect(found.touching,where).toEqual([]);expect(found.outside,where).toEqual([]);
  }
});

test('a hit lights the edge it came from and does not block the pointer',async({page})=>{
  const match=await enter(page);await match.join();
  const glow=page.locator('#damage-direction');let id=0;
  for(const direction of ['left','right','top','bottom'] as const){
    // The glow lives for 0.6 s, and a busy machine can go that long without a frame.
    // So a watcher is in place before the hit, and what it saw waits to be read.
    const note=await page.evaluateHandle(direction=>{
      const glow=document.querySelector<HTMLElement>('#damage-direction')!;
      const note:{seen:null|{left:number;right:number;top:number;bottom:number;area:number;pointer:string}}={seen:null};
      new MutationObserver((_,watcher)=>{
        if(glow.classList.contains('hidden')||glow.dataset.direction!==direction)return;
        watcher.disconnect();const box=glow.getBoundingClientRect();
        note.seen={left:box.left,right:innerWidth-box.right,top:box.top,bottom:innerHeight-box.bottom,area:box.width*box.height,pointer:getComputedStyle(glow).pointerEvents};
      }).observe(glow,{attributes:true});
      return note;
    },direction);
    match.send({hp:90-id*5,hit_feedback:{id:++id,direction,age:0}});
    const seen=(await (await page.waitForFunction(note=>note.seen,note)).jsonValue())!;
    expect(Math.abs(seen[direction]),direction).toBeLessThan(1);
    expect(seen.area,direction).toBeGreaterThan(10000);
    expect(seen.pointer).toBe('none');
    await expect(glow).toBeHidden();
  }
});

test('display switches, minimap size and spectating keep hiding what they name',async({page})=>{
  const match=await enter(page);await match.join();match.send();
  const map=page.locator('.minimap-panel'),width=async()=>(await map.boundingBox())!.width;
  const normal=await width(),resize=(value:string)=>page.locator('#option-minimap-scale').evaluate((input:HTMLInputElement,value)=>{input.value=value;input.dispatchEvent(new Event('change',{bubbles:true}))},value);
  await resize('1.4');
  await expect.poll(async()=>Math.round((await width())/normal*100)).toBe(140);
  for(const [w,h] of SIZES){await page.setViewportSize({width:w,height:h});expect((await layout(page)).touching,`large minimap at ${w}x${h}`).toEqual([])}
  await page.setViewportSize({width:1280,height:800});await resize('1');
  await page.locator('#settings').click();
  await expect(page.locator('#options-panel')).toBeInViewport({ratio:1});
  for(const [option,...hidden] of [['minimap','.minimap-panel'],['weapons','.loadout-panel','.ability-stack','.upgrade-box'],['perf','#perf-label']]){
    const target=page.locator('#option-'+option);
    await target.uncheck();for(const part of hidden)await expect(page.locator(part)).toBeHidden();
    await target.check();for(const part of hidden)await expect(page.locator(part)).toBeVisible();
  }
  await page.locator('#settings').click();
  await page.locator('#restart').click();
  await expect(page.locator('.hud-left')).toBeHidden();
  await page.locator('#room-code').fill('HUDLAB');await page.getByRole('button',{name:'Spectate'}).click();
  await expect(page.getByText('SPECTATING',{exact:true})).toBeVisible();
  for(const part of ['.vitals','.tally','.weapon-readout','.loadout-panel','.ability-stack','.upgrade-box'])await expect(page.locator(part)).toBeHidden();
  await expect(map).toBeVisible();
});

test('banner, results and ranking fit every window with their actions in reach',async({page})=>{
  const match=await enter(page);await match.join();
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});const where=`${width}x${height}`;
    match.send({hp:0,dead:true,respawn_in:3,death_feedback:{id:1,cause:'combat',killer:'Rival number 1',weapon:'flare'}});
    await expect(page.locator('#death-banner')).toBeInViewport({ratio:1});
    expect((await layout(page,'#death-banner,.vitals,.tally,.minimap-panel,.match-state,.ability,.weapon-readout')).touching,where).toEqual([]);
    match.send({},{winner:'local',map_votes:{tidal:1,glass:2,ember:0},map_vote_in:12},11);
    await expect(page.locator('.match-result-row')).toHaveCount(8);
    await expect(page.locator('#match-result')).toBeInViewport({ratio:1});
    expect(await page.locator('.match-result-row span').evaluateAll(names=>names.filter(name=>name.scrollWidth>name.clientWidth+1).length),'cut names in the results at '+where).toBe(0);
    for(const name of ['Save replay','Play again','Back to lobby']){
      const action=page.locator('#match-result').getByRole('button',{name,exact:true});
      await action.scrollIntoViewIfNeeded();await expect(action,name+' at '+where).toBeInViewport({ratio:1});
    }
    match.send({},{},19);
    await expect(page.locator('#match-result')).toBeHidden();
    await page.keyboard.down('Tab');
    const board=page.locator('#scoreboard');
    await expect(board).toBeInViewport({ratio:1});await expect(board.locator('.score-row')).toHaveCount(20);
    expect(await board.evaluate(element=>element.scrollHeight-element.clientHeight),'rows below the fold at '+where).toBeLessThanOrEqual(0);
    expect(await board.locator('.score-row span:first-child').evaluateAll(names=>names.filter(name=>name.scrollWidth>name.clientWidth+1).length),'cut names at '+where).toBe(0);
    await page.keyboard.up('Tab');
    await page.locator('#settings').click();
    const options=page.locator('#options-panel');
    await expect(options).toBeInViewport({ratio:1});
    expect(await options.evaluate(element=>element.scrollHeight-element.clientHeight),'settings below the fold at '+where).toBeLessThanOrEqual(0);
    await page.locator('#settings').click();
  }
});

test('lobby leads with the name and the entry button, and open options stay inside',async({page})=>{
  await page.route('**/api/arena/rooms',route=>route.fulfill({json:Array.from({length:7},(_,index)=>({code:'ROOM0'+index,map:'tidal',map_name:'Mosswood Crossing',mode:'normal',mode_name:'Infection Survival',players:index,capacity:24}))}));
  await page.goto('/arena/');
  await expect(page.locator('.room-card')).toHaveCount(7);
  const start=page.getByRole('button',{name:'Enter the arena'}),toggle=page.locator('#toggle-advanced');
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});const where=`${width}x${height}`;
    await expect(page.getByLabel('Pilot name')).toBeInViewport({ratio:1});
    await expect(start).toBeInViewport({ratio:1});
    const before=(await start.boundingBox())!;
    await toggle.click();
    await page.locator('.lobby-card').evaluate(card=>card.scrollTo(0,0));
    const after=(await start.boundingBox())!;
    expect(Math.abs(after.y-before.y),'entry button moved at '+where).toBeLessThan(2);
    const spill=await page.locator('.lobby-card').evaluate(card=>[...card.querySelectorAll<HTMLElement>('.sign *')].filter(element=>{
      const panel=element.closest('.sign')!.getBoundingClientRect(),box=element.getBoundingClientRect();
      return box.width>0&&(box.left<panel.left-1||box.right>panel.right+1);
    }).map(element=>element.id||element.className));
    expect(spill,where).toEqual([]);
    expect((await layout(page,'.lobby-main,.open-rooms')).touching,where).toEqual([]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),where).toBe(true);
    for(const option of ['[data-mode="zombie_coop"]','#skin-cycle','[data-map="ember"]']){
      await page.locator(option).scrollIntoViewIfNeeded();await expect(page.locator(option),option+' at '+where).toBeInViewport({ratio:.95});
    }
    await toggle.click();await page.locator('.lobby-card').evaluate(card=>card.scrollTo(0,0));
  }
});

test('the lobby lets the field show through and frames the painted art',async({page})=>{
  // game.js paints these canvases; the page owes it the agreed bitmaps and shapes.
  const match=await enter(page);
  const slots=(selector:string)=>page.locator(selector).evaluateAll(found=>(found as HTMLCanvasElement[]).map(slot=>(
    {bitmap:slot.width+'x'+slot.height,width:slot.clientWidth,height:slot.clientHeight,ratio:slot.clientWidth/slot.clientHeight})));
  const veil=await page.locator('#start-screen').evaluate(element=>{const style=getComputedStyle(element);return {color:style.backgroundColor,image:style.backgroundImage}});
  expect(veil.color).toBe('rgba(0, 0, 0, 0)');expect(veil.image).toContain('linear-gradient');
  await page.locator('#toggle-advanced').click();
  for(const [width,height] of SIZES){
    await page.setViewportSize({width,height});const where=`${width}x${height}`;
    const maps=await slots('[data-map] canvas[data-map-preview]'),skins=await slots('#skin-cycle #skin-canvas');
    expect(maps.map(slot=>slot.bitmap),where).toEqual(['480x320','480x320','480x320']);
    for(const slot of maps){expect(Math.abs(slot.ratio-1.5),'map picture at '+where).toBeLessThan(.12);expect(slot.width,where).toBeGreaterThan(80)}
    expect(skins.map(slot=>[slot.bitmap,slot.height]),'pilot picture at '+where).toEqual([['136x160',80]]);
  }
  await match.join();
  for(const owned_weapons of [['pulse','rotary'],Object.keys(WEAPONS)]){
    match.send({owned_weapons});await expect(page.locator('.weapon-slot')).toHaveCount(owned_weapons.length);
    for(const [width,height] of SIZES){
      await page.setViewportSize({width,height});
      for(const slot of await slots('.weapon-glyph')){expect(Math.abs(slot.ratio-2),`weapon picture at ${width}x${height}`).toBeLessThan(.12);expect(slot.width).toBeGreaterThan(32)}
    }
  }
});

test('keyboard focus is always drawn',async({page})=>{
  await page.goto('/arena/');
  await page.getByLabel('Pilot name').focus();
  for(let step=0;step<8;step+=1){
    await page.keyboard.press('Tab');
    const ring=await page.evaluate(()=>{const style=getComputedStyle(document.activeElement!);return {name:document.activeElement!.id||document.activeElement!.className,style:style.outlineStyle,width:parseFloat(style.outlineWidth)}});
    expect(ring.style,ring.name).toBe('solid');
    expect(ring.width,ring.name).toBeGreaterThanOrEqual(2);
  }
});
