(() => {
  const canvas = document.querySelector('#arena');
  const ctx = canvas.getContext('2d',{alpha:false,desynchronized:true});
  // The picture fills the frame without stretching. The window's shape decides
  // the view's width and height while its area stays fixed, so nobody sees
  // more of the field than anyone else.
  const VIEW_AREA = 960*640, MAX_BACKING = 4.1e6;
  let W = 960, H = 640;
  // The panels are drawn for Bahnschrift and Segoe UI, which only Windows has. Where
  // the stand-in runs wider, as on most phones, every text is set that much smaller
  // and takes the same room. Designed widths at 100px, for the three texts below.
  (function fitFonts(){
    const root=document.documentElement,pen=document.createElement('canvas').getContext('2d');
    const width=(family,text)=>{pen.font='600 100px '+family;return pen.measureText(text).width};
    const fonts=[['--font-num',215,759,527],['--font-ui',222,759,553]].map(([name,...designed])=>{
      const family=getComputedStyle(root).getPropertyValue(name);
      const wider=Math.max(...['0000','HEALTH ENERGY','Move speed'].map((text,index)=>width(family,text)/designed[index]));
      return {wider,zero:width(family,'0')/100};
    });
    if(fonts.some(font=>font.wider>1.02))root.style.setProperty('--fit','ch-width '+Math.min(...fonts.map(font=>font.zero/Math.max(1,font.wider))).toFixed(4));
  })();
  // A phone's HUD covers part of the view. Upright, the camera centres the pilot in
  // what is left; it may also look a little past the map, so nobody who walks
  // along the edge hides under a panel.
  let phoneShift=0,phoneTop=0,phoneBottom=0,phoneRight=0;
  function fitCanvas(){
    const frame=canvas.parentElement,wide=frame.clientWidth,tall=frame.clientHeight;
    if(!wide||!tall)return false;
    const oldW=W,oldH=H;H=Math.sqrt(VIEW_AREA*tall/wide);W=VIEW_AREA/H;
    mouse.x*=W/oldW;mouse.y*=H/oldH;
    // What the panels take on each side (CSS px, as in game.css), in world px. The
    // outermost tiles leave 66 above a pilot, 98 below and 96 to the right. A second
    // row of weapons counts along the lower edge only; elsewhere the view stays put.
    const upright=wide<=600&&tall>480,flat=tall<=480,unit=W/wide/CAMERA_ZOOM;
    const above=(upright?220:flat?110:0)*unit,below=(upright||flat?120:0)*unit;
    const secondRow=upright||flat?Math.max(0,document.querySelector('#weapon-list').offsetHeight-44)*unit:0;
    phoneShift=upright?(above-below)/2:0;phoneTop=Math.max(0,above-66);
    phoneBottom=Math.max(0,below+secondRow-98);phoneRight=Math.max(0,(flat?136:0)*unit-96);
    let scale=Math.min(2.5,Math.max(1,window.devicePixelRatio||1))*[1,.8,.66,.66][quality.level];
    scale*=Math.min(1,Math.sqrt(MAX_BACKING/(wide*tall*scale*scale)));
    const width=Math.max(1,Math.round(wide*scale)),height=Math.max(1,Math.round(tall*scale));
    if(canvas.width===width&&canvas.height===height)return false;
    canvas.width=width;canvas.height=height;invalidateTerrain();return true;
  }
  const WORLD_W = 3000, WORLD_H = 2000;
  const CAMERA_ZOOM = 1.08;
  const CAMERA_MOUSE_LOOK_AHEAD = 128;
  // How long the camera keeps looking at the body after the local pilot dies,
  // so the topple is actually readable before the view hands over.
  const CORPSE_LINGER_MS = 1400;
  // A browser-scoped identity. The server keys career stats on this id, so it
  // has to survive reloads without asking the player to sign up.
  function stableClientId(){
    let value='';
    try{value=localStorage.getItem('morrow-fields-client-id')||''}catch{}
    if(!value){
      value='p'+Math.random().toString(36).slice(2,10)+Date.now().toString(36);
      try{localStorage.setItem('morrow-fields-client-id',value)}catch{}
    }
    return value;
  }
  const CLIENT_ID=stableClientId();
  const miniMap = document.querySelector('#mini-map'), miniCtx = miniMap.getContext('2d');
  const ui = {
    guide: document.querySelector('#onboarding'), guideTitle: document.querySelector('#guide-title'), guideCopy: document.querySelector('#guide-copy'), guideKeys: document.querySelector('#guide-keys'), guideStep: document.querySelector('#guide-step'), guideNote: document.querySelector('#guide-note'), guideNext: document.querySelector('#guide-next'), guideBack: document.querySelector('#guide-back'), guideSkip: document.querySelector('#guide-skip'),
    deathReceipt: document.querySelector('#death-receipt'), damageDirection: document.querySelector('#damage-direction'), createRoom: document.querySelector('#create-room'), inviteNote: document.querySelector('#invite-note'),
    start: document.querySelector('#start-screen'), startButton: document.querySelector('#start'), watchRoom: document.querySelector('#watch-room'),
    restart: document.querySelector('#restart'), name: document.querySelector('#nickname'),
    room: document.querySelector('#room-code'), status: document.querySelector('#lobby-status'),
    health: document.querySelector('#health-fill'), healthNumber: document.querySelector('#health-number'), armor: document.querySelector('#armor-fill'), energy: document.querySelector('#energy-fill'),
    score: document.querySelector('#score'), kills: document.querySelector('#kills'),
    deaths: document.querySelector('#deaths'), timer: document.querySelector('#timer'),
    dash: document.querySelector('#dash-fill'), slowAbilities: [...document.querySelectorAll('.ability:not([data-ability="dash"])')], weapon: document.querySelector('#weapon-name'),
    ammo: document.querySelector('#ammo'), info: document.querySelector('#weapon-info'), reloadStatus: document.querySelector('#reload-status'), reloadFill: document.querySelector('#reload-fill'), reloadLabel: document.querySelector('#reload-label'),
    upgradePoints: document.querySelector('#upgrade-points'),
    confirmUpgrade: document.querySelector('#confirm-upgrade'),
    toggleAdvanced: document.querySelector('#toggle-advanced'), profileLine: document.querySelector('#profile-line'),
    levelBadge: document.querySelector('#level-badge'),
    xpFill: document.querySelector('#xp-fill'), xpLabel: document.querySelector('#xp-label'),
    state: document.querySelector('#state-label'), perf: document.querySelector('#perf-label'), settings: document.querySelector('#settings'), optionsPanel: document.querySelector('#options-panel'), copyRoom: document.querySelector('#copy-room'),
    toast: document.querySelector('#toast'), mapName: document.querySelector('#map-name'),
    pilotCount: document.querySelector('#pilot-count'), deathBanner: document.querySelector('#death-banner'),
    deathStatus: document.querySelector('#death-status'), matchResult: document.querySelector('#match-result'), matchResultTitle: document.querySelector('#match-result-title'), matchResultSubtitle: document.querySelector('#match-result-subtitle'), matchResultRows: document.querySelector('#match-result-rows'), mapVote: document.querySelector('#map-vote'), mapVoteStatus: document.querySelector('#map-vote-status'), mapVoteProgressFill: document.querySelector('#map-vote-progress-fill'), matchResultReplay: document.querySelector('#match-result-replay'), matchResultAgain: document.querySelector('#match-result-again'), matchResultLobby: document.querySelector('#match-result-lobby'), replayFile: document.querySelector('#option-replay-file'), replayControls: document.querySelector('#replay-controls'), replayToggle: document.querySelector('#replay-toggle'), replaySeek: document.querySelector('#replay-seek'), replayTime: document.querySelector('#replay-time'), replayExit: document.querySelector('#replay-exit'), skinCycle: document.querySelector('#skin-cycle'),
    skinName: document.querySelector('#skin-name'), lobbyChatList: document.querySelector('#lobby-chat-list'),
    lobbyChatForm: document.querySelector('#lobby-chat-form'), lobbyChatInput: document.querySelector('#lobby-chat-input'),
  };
  const WEAPON_KEYS = ['pulse','lobber','flame','rotary','flare','prism','seeker','cursor','scatter','rapid_flare','rapid_lobber','healing_wave','energy_sniper','bug'];
  const KEY_WEAPONS = {'1':'pulse','2':'lobber','3':'flame','4':'rotary','5':'flare','6':'prism','7':'seeker','8':'cursor','0':'scatter','n':'rapid_flare','m':'rapid_lobber','h':'healing_wave','j':'energy_sniper','l':'bug'};
  const PILOT_SKINS = [
    {id:'wayfinder',name:'Grove Scout'},
    {id:'orchard',name:'Sunvale Harvester'},
    {id:'ember',name:'Redleaf Warden'},
    {id:'gear',name:'Gear Courier'},
  ];
  const keys = new Set(), mouse = {x:W/2,y:H/2,down:false};
  const touch = {moveId:null,aimId:null,moveX:0,moveY:0,originX:0,originY:0};
  let socket, lobbySocket, lobbyReconnectTimer, id, room, roomCapacity=20, map='tidal', mode='normal', modeName='Normal Deathmatch', maps={}, weapons={}, players=[], previousPlayers=new Map(), spectatorMode=false, privatePlayer=null, privateVotedMap=null, lastStateMessage=null;
  let cameraX=W/2,cameraY=H/2,spectatorTarget=null,spectatorId=null;
  let cameraShake=0, screenShake=0, explosionFlash=0, damageFlash=0, hitConfirm=0, killConfirm=0, weaponRecoil=new Map(), cameraKickX=0, cameraKickY=0, ownDeathAt=0;
  let drawCostMs=0, drawFrameMs=0, terrainBuilds=0;
  let debugProjectiles=[], projectiles=[], pickups=[], pickupSpawns=[], resources=[], resourceSpawns=[], previousProjectileIds=new Set(), projectileTrails=new Map(), particles=[], rings=[], muzzles=[], briefShots=[], damageNumbers=[], started=false;
  let flags={}, teamScores={'0':0,'1':0}, winner=null;
  let selectedMap='tidal', selectedMode='normal', selectedSkin='wayfinder', selectedUpgrade='vitality', last=0, stateAt=0, stateIntervalMs=50, stateJitter=4, startedAt=0, dashReadyAt=0, inputTimer, inputIntervalMs=25, pingTimer, roomTimer, toastTimer, reconnectTimer=null, reconnectAttempts=0, intentionalSocketClose=false;
  let latestFeedId=0, rackSignature='', lastHudAt=0, fpsFrames=0, fpsWindowAt=performance.now(), fpsValue=0, pingValue=0, resultShown=false, stateMsgs=0, stateRate=0;
  let roundNumber=null, roundRemaining=null, roundElapsed=0, animationFrameId=null, joinError='', damageTimer=null, lastHitId=null;
  const renderSamples=[];
  const MAX_RENDER_FPS=100, MAX_PARTICLES=520, MAX_RINGS=110, MAX_MUZZLES=48, HUD_INTERVAL_MS=100, PICKUP_RESPAWN_SECONDS=45, RESOURCE_RESPAWN_SECONDS=38;
  let minimapStaticCanvas=null,minimapStaticKey=null;
  const MISSILE_KINDS=new Set(['rocket','seeker','cursor','bug']);
  const MAX_REPLAY_FRAMES=240;
  let replayFrames=[],replayFrame=null;
  const displaySettings={lowEffects:false,minimap:true,weapons:true,chat:true,perf:true,minimapScale:1,volume:.35};
  let audioContext=null,audioLastShotAt=0,replayMode=false,replayData=null,replayElapsed=0,replayLastAt=0,replayFrameIndex=0,replayDuration=0,replayPaused=false,replayLoopActive=false,replayStopTimer=null;

  const wsQuery=()=>location.search||'';
  const wsUrl=()=>(location.protocol==='https:'?'wss://':'ws://')+location.host+'/arena/ws'+wsQuery();
  const lobbyWsUrl=()=>(location.protocol==='https:'?'wss://':'ws://')+location.host+'/arena/ws/lobby'+wsQuery();
  // Hosting proxies can reject WebSocket upgrades that carry an Origin header,
  // which a browser always sends. Every connection therefore falls back to an
  // HTTP long-poll transport served by the same room handlers.
  const FORCE_HTTP=/\btransport=http\b/.test(location.search);
  function openTransport(kind,url){
    const socketLike={readyState:0,onopen:null,onmessage:null,onerror:null,onclose:null,http:false};
    let ws=null,sid=null,cursor=0,stopped=false,retryTimer=null,guardTimer=null;
    const fire=(handler,arg)=>{if(typeof handler==='function'){try{handler(arg)}catch(error){console.error(error)}}};
    let outbox=[],flushing=false,sawData=false,streamRetry=0,tickMode=false,uploadTimer=null,uploadedAt=0;
    const halt=()=>{stopped=true;socketLike.readyState=3;clearTimeout(retryTimer);retryTimer=null;clearTimeout(guardTimer);guardTimer=null;clearInterval(uploadTimer);uploadTimer=null;removeEventListener('pagehide',socketLike.close)};
    // The server has ended this connection: pass it on, so the page can open a new one.
    const end=()=>{if(!stopped){halt();fire(socketLike.onclose)}};
    const deliver=data=>{
      if(stopped)return true;
      if(Number.isFinite(data.cursor))cursor=data.cursor;
      const list=data.messages||[];
      if(list.length)sawData=true;
      for(const text of list)fire(socketLike.onmessage,{data:text});
      if(data.closed)end();
      return stopped;
    };
    // The upload channel runs several requests in parallel: on a long round trip
    // a single in-flight POST would throttle input to one update per second.
    let inflight=0;
    const MAX_UPLOADS=6;
    const upload=(messages,goodbye=false)=>fetch('/api/arena/transport/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sid,messages,close:goodbye}),keepalive:goodbye});
    const flush=()=>{
      if(stopped||!sid||inflight>=MAX_UPLOADS)return;
      if(!outbox.length){
        // The server gives up on a page that says nothing for two minutes, and
        // whoever only reads the lobby chat has nothing to say.
        if(performance.now()-uploadedAt<30000)return;
        outbox.push({type:'ping'});
      }
      const batch=outbox;outbox=[];inflight+=1;uploadedAt=performance.now();
      upload(batch)
        .then(response=>response.json().then(data=>{if(data.closed)end()},()=>{}),()=>{outbox=batch.concat(outbox)})
        .finally(()=>{inflight-=1});
    };
    // Fallback used only when the push channel cannot stream: one round trip
    // carries the queued inputs up and the newest state down.
    const startTick=()=>{
      if(tickMode||stopped)return;
      tickMode=true;
      const loop=()=>{
        if(stopped||!sid)return;
        const batch=outbox;outbox=[];flushing=true;
        fetch('/api/arena/transport/tick',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sid,cursor,messages:batch,wait:0.05})})
          .then(response=>response.json())
          .then(data=>{
            flushing=false;
            if(deliver(data))return;
            loop();
          })
          .catch(()=>{flushing=false;outbox=batch.concat(outbox);if(!stopped)retryTimer=setTimeout(loop,400)});
      };
      loop();
    };
    // Primary channel: one long-lived response, so a frame costs no round trip.
    const startStream=async()=>{
      if(stopped||!sid)return;
      try{
        const response=await fetch('/api/arena/transport/stream?sid='+encodeURIComponent(sid)+'&cursor='+cursor,{cache:'no-store'});
        if(response.status===404&&sawData){end();return}
        if(!response.ok||!response.body)throw new Error('stream unavailable');
        const reader=response.body.getReader();
        const decoder=new TextDecoder();
        let buffer='';
        streamRetry=0;
        while(!stopped){
          const read=await reader.read();
          if(read.done)break;
          buffer+=decoder.decode(read.value,{stream:true});
          let cut;
          while((cut=buffer.indexOf('\n\n'))>=0){
            const block=buffer.slice(0,cut);buffer=buffer.slice(cut+2);
            block.split('\n').forEach(line=>{
              if(stopped)return;
              if(line.startsWith('data: ')){
                sawData=true;fire(socketLike.onmessage,{data:line.slice(6)});
              }else if(line.startsWith(': cursor ')){
                const value=Number(line.slice(9));if(Number.isFinite(value))cursor=value;
              }else if(line===': closed')end();
            });
          }
        }
      }catch(error){streamRetry+=1}
      if(stopped)return;
      if(!sawData){startTick();return}
      retryTimer=setTimeout(startStream,Math.min(3000,400*streamRetry+300));
    };
    const startHttp=()=>{
      if(socketLike.http||stopped)return;
      socketLike.http=true;
      if(ws){try{ws.close()}catch(error){}}
      fetch('/api/arena/transport/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind})})
        .then(response=>response.json())
        .then(data=>{
          if(stopped||!data.sid)throw new Error('no transport session');
          sid=data.sid;cursor=0;socketLike.readyState=1;uploadedAt=performance.now();fire(socketLike.onopen);
          startStream();uploadTimer=setInterval(flush,60);addEventListener('pagehide',socketLike.close);
          setTimeout(()=>{if(!sawData&&!stopped)startTick()},3500);
        })
        .catch(()=>{halt();fire(socketLike.onerror);fire(socketLike.onclose)});
    };
    if(FORCE_HTTP){startHttp()}
    else{
      try{ws=new WebSocket(url)}catch(error){ws=null;startHttp()}
      if(ws){
        guardTimer=setTimeout(()=>{if(socketLike.readyState!==1)startHttp()},2500);
        ws.onopen=()=>{clearTimeout(guardTimer);guardTimer=null;if(socketLike.http)return;socketLike.readyState=1;fire(socketLike.onopen)};
        ws.onmessage=event=>{if(!socketLike.http)fire(socketLike.onmessage,event)};
        ws.onerror=()=>{if(socketLike.readyState!==1)startHttp()};
        ws.onclose=()=>{if(socketLike.http)return;if(socketLike.readyState===1){halt();fire(socketLike.onclose)}};
      }
    }
    socketLike.send=text=>{
      if(socketLike.readyState!==1)return;
      if(!socketLike.http){if(ws)ws.send(text);return}
      let message;try{message=JSON.parse(text)}catch(error){return}
      // Input and ping carry absolute state, so a newer one replaces the one that
      // waits last. A button that changed waits its turn: a short click is over
      // before the next upload, and the server still has to see it pressed.
      const last=outbox[outbox.length-1];
      const outdated=last?.type===message.type&&(message.type==='ping'||message.type==='input'&&['fire','alt_fire','aiming'].every(button=>last[button]===message[button]));
      if(outdated)outbox[outbox.length-1]=message;else outbox.push(message);
      while(outbox.length>32)outbox.splice(Math.max(0,outbox.findIndex(queued=>queued.type==='input')),1);
    };
    socketLike.close=()=>{
      const wasOpen=socketLike.readyState===1;
      halt();
      // Like a WebSocket: deliver what still waits, then say goodbye. The page may
      // be on its way out, so this upload has to outlive it.
      if(sid&&wasOpen)upload(outbox,true).catch(()=>{});
      if(ws){try{ws.close()}catch(error){}}
      if(wasOpen)fire(socketLike.onclose);
    };
    return socketLike;
  }

  const testReconnectMode=new URLSearchParams(location.search).has('test-reconnect');
  const PRIVATE_PLAYER_FIELDS=['id','energy','abilities','owned_weapons','upgrades','ammo','level','xp','xp_to_next','xp_start','stat_points','hit_feedback','death_feedback'];
  function privatePlayerFields(player){
    if(!player)return null;
    const fields={};for(const key of PRIVATE_PLAYER_FIELDS)if(Object.prototype.hasOwnProperty.call(player,key))fields[key]=player[key];
    return fields;
  }
  function hasOwnerPrivateFields(player){
    return Number.isFinite(player?.energy)&&Array.isArray(player.owned_weapons)&&
      player.upgrades&&typeof player.upgrades==='object'&&player.ammo&&typeof player.ammo==='object';
  }
  const GUIDE_KEY='morrow-fields-guide-v1';
  let guideSeen=false, guideIndex=0, guideThenJoin=false, guideReturnFocus=null;
  try{guideSeen=localStorage.getItem(GUIDE_KEY)==='done'}catch{}
  const GUIDE_STEPS=[
    {title:'Move, aim, and land the first shot',copy:'Move with WASD, aim with the mouse, and hold left click to fire. Right click dashes you out of trouble.',keys:['W A S D · Move','Left click · Fire','Right click · Dash']},
    {title:'Grab supplies and a weapon that suits you',copy:'Walk over a weapon to pick it up, then switch with the number keys, the mouse wheel, or the loadout panel on the right. When ammo runs out, find matching pickups and press R to reload.',keys:['Walk over a weapon · Auto pickup','Number keys / wheel · Switch weapon','R · Reload']},
    {title:'Break out with abilities and spend your points',copy:'With enough energy, press Q for Shield and E for Repair. Every level grants 2 stat points: pick a stat on the right, then press Space to confirm. Death keeps your match growth, and the next match starts everyone at level 1.',keys:['Q / E · Abilities','Pick a stat → Space','Level resets each match · Career stats persist']},
  ];
  function guideIsOpen(){return !ui.guide.classList.contains('hidden')}
  function renderGuide(){
    const step=GUIDE_STEPS[guideIndex];ui.guideTitle.textContent=step.title;ui.guideCopy.textContent=step.copy;
    ui.guideStep.textContent='0'+(guideIndex+1)+' / 03';ui.guideKeys.replaceChildren();
    for(const label of step.keys){const key=document.createElement('kbd');key.textContent=label;ui.guideKeys.append(key)}
    ui.guideBack.disabled=guideIndex===0;
    ui.guideNext.textContent=guideIndex===2?(guideThenJoin?'Ready — enter the arena':'Done'):'Next';
    ui.guideNote.textContent=started?'The match is still running; your pilot holds still while you read.':'You have not entered yet, so read at your own pace.';
  }
  function openGuide(thenJoin=false){
    guideIndex=0;guideThenJoin=thenJoin;guideReturnFocus=document.activeElement;
    keys.clear();mouse.down=false;touch.moveX=touch.moveY=0;
    ui.optionsPanel.classList.add('hidden');ui.settings.setAttribute('aria-expanded','false');
    ui.guide.classList.remove('hidden');renderGuide();ui.guideNext.focus();if(started)sendInput();
  }
  function closeGuide(){
    guideSeen=true;try{localStorage.setItem(GUIDE_KEY,'done')}catch{}
    ui.guide.classList.add('hidden');const enter=guideThenJoin;guideThenJoin=false;
    if(enter)join();else if(started)canvas.focus();else guideReturnFocus?.focus();
  }
  ui.guideNext.addEventListener('click',()=>{if(guideIndex<2){guideIndex++;renderGuide()}else closeGuide()});
  ui.guideBack.addEventListener('click',()=>{if(guideIndex>0){guideIndex--;renderGuide()}});
  ui.guideSkip.addEventListener('click',closeGuide);
  document.querySelector('#review-guide').addEventListener('click',()=>openGuide());
  ui.guide.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();closeGuide();return}
    if(event.key==='Tab'){
      const buttons=[...ui.guide.querySelectorAll('button:not(:disabled)')],first=buttons[0],last=buttons.at(-1);
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    }
  });
  function combatFeedback(player){
    const hit=player?.hit_feedback;
    if(hit&&hit.id!==lastHitId){
      lastHitId=hit.id;clearTimeout(damageTimer);ui.damageDirection.classList.add('hidden');
      if(['left','right','top','bottom'].includes(hit.direction)&&hit.age<.6){
        ui.damageDirection.dataset.direction=hit.direction;
        ui.damageDirection.textContent={left:'◀ Hit from the left',right:'Hit from the right ▶',top:'▲ Hit from above',bottom:'▼ Hit from below'}[hit.direction];
        ui.damageDirection.classList.remove('hidden');
        damageTimer=setTimeout(()=>ui.damageDirection.classList.add('hidden'),Math.max(0,(.6-hit.age)*1000));
      }
    }
    const death=player?.death_feedback;
    setText(ui.deathReceipt,!player?.dead?'':death?.cause==='river'?'Fell into the river':death?.cause==='self'?'Was taken out by their own '+(weapons[death.weapon]?.name||death.weapon||'a blast')+'':death?'Was taken out by '+(death.killer||'an opponent')+' with '+(weapons[death.weapon]?.name||death.weapon||'a weapon')+'':'Waiting for the combat report…');
  }
  function appendLobbyChat(message){
    const list=ui.lobbyChatList;if(!list)return;
    list.querySelector('.lobby-chat-empty')?.remove();
    const row=document.createElement('div');row.className='lobby-chat-line';
    const timeLabel=document.createElement('span');timeLabel.className='lobby-chat-time';
    timeLabel.textContent=new Date((message.at||Date.now()/1000)*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
    const name=document.createElement('b');name.className='lobby-chat-name';name.textContent=message.name||'Rifter';
    const content=document.createElement('span');content.textContent=message.content||'';
    row.append(timeLabel,name,content);list.append(row);
    while(list.children.length>30)list.firstElementChild.remove();
    list.scrollTop=list.scrollHeight;
  }
  function connectLobbyChat(){
    if(started||!ui.lobbyChatList||[WebSocket.CONNECTING,WebSocket.OPEN].includes(lobbySocket?.readyState))return;
    lobbySocket=openTransport('lobby',lobbyWsUrl());
    const current=lobbySocket;
    current.onmessage=event=>{
      let message;try{message=JSON.parse(event.data)}catch{return}
      if(message.type==='history'){
        ui.lobbyChatList.replaceChildren();
        (message.messages||[]).slice(-30).forEach(appendLobbyChat);
      }else if(message.type==='chat')appendLobbyChat(message.message);
      else if(message.type==='error')toast(message.message);
    };
    current.onclose=()=>{
      if(lobbySocket===current)lobbySocket=null;
      clearTimeout(lobbyReconnectTimer);
      if(!started)lobbyReconnectTimer=setTimeout(connectLobbyChat,3000);
    };
    current.onerror=()=>{};
  }
  const send=data=>{if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(data))};
  const mapDef=()=>maps[map]||{accent:'#55d7c1',ground:'#10252a',obstacles:[],cover:[]};
  const localPlayer=()=>players.find(p=>p.id===id);
  if(testReconnectMode){
    const finite=(value,fallback)=>Number.isFinite(value)?value:fallback;
    window.__morrowTestHandle=message=>handle(message);
    window.__morrowTestPerformance=(since=0)=>{
      const samples=renderSamples.filter(sample=>sample.at>=since),n=samples.length;
      const summarize=values=>{values.sort((a,b)=>a-b);return {p50:values[Math.floor(values.length*.5)]||0,p95:values[Math.min(values.length-1,Math.floor(values.length*.95))]||0,max:values.at(-1)||0}};
      return {frames:n,fps:n>1?(n-1)*1000/(samples.at(-1).at-samples[0].at):0,
        draw_ms:summarize(samples.map(s=>s.draw_ms)),frame_ms:summarize(samples.slice(1).map((s,i)=>s.at-samples[i].at)),
        terrain_builds:terrainBuilds,viewport:[Math.round(W),Math.round(H)],backing:[canvas.width,canvas.height],quality:quality.level,dpr:devicePixelRatio};
    };
    window.__morrowTestLocalPlayer=()=>{const p=localPlayer();return p?{id:p.id,x:p.x,y:p.y,weapon:p.weapon,owned_weapons:p.owned_weapons,ammo:p.ammo,energy:p.energy,armor:p.armor,hp:p.hp,max_hp:p.max_hp,dead:p.dead,knocked:p.knocked,jumping:p.jumping,state_interval_ms:stateIntervalMs,input_interval_ms:inputIntervalMs,render_target_fps:MAX_RENDER_FPS,camera_x:cameraX,camera_y:cameraY,own_death_at:ownDeathAt,now:performance.now()}:null};
    window.__morrowTestSetLocal=(patch={})=>{const p=localPlayer();if(!p)return null;for(const k in patch){if(k==='x'||k==='y')continue;p[k]=patch[k];}return {hp:p.hp,armor:p.armor,max_armor:p.max_armor,max_hp:p.max_hp};};
    window.__morrowTestSpawnProjectile=(opts={})=>{
      // Dev-only: draw any weapon's projectile without waiting for a pickup.
      const me=localPlayer(),key=opts.weapon||'pulse',w=weapons[key]||{},speed=finite(opts.speed,w.speed||300),range=finite(w.range,420);
      const life=finite(opts.life,speed>1?Math.max(.08,range/speed):4),x=finite(opts.x,me?me.x:cameraX),y=finite(opts.y,me?me.y:cameraY),dir=finite(opts.dir,0);
      const shot={id:'dev-shot-'+Math.random().toString(36).slice(2),owner:me?me.id:'dev',weapon:key,kind:opts.kind||w.kind||'bolt',age:finite(opts.age,0),
        x,y,vx:Math.cos(dir)*speed,vy:Math.sin(dir)*speed,total_life:life,blast:finite(opts.blast,w.blast||0),color:opts.color||w.color||'#ffffff',
        target_x:x+Math.cos(dir)*range,target_y:y+Math.sin(dir)*range};
      debugProjectiles.push(shot);return shot;
    };
    window.__morrowTestSpawnArc=opts=>window.__morrowTestSpawnProjectile({weapon:'rapid_lobber',...opts,kind:'arc'});
    window.__morrowTestClear=()=>{debugProjectiles.length=0;muzzles.length=0;briefShots.length=0;rings.length=0;particles.length=0};
    window.__morrowTestProject=(x,y)=>{
      // Normalised viewport position of a world point, for labelling captures.
      const nx=((x-cameraX)*CAMERA_ZOOM+W/2)/W,ny=((y-cameraY)*CAMERA_ZOOM+H/2)/H,r=canvas.getBoundingClientRect();
      return {x:r.left+nx*r.width,y:r.top+ny*r.height,inside:nx>=0&&nx<=1&&ny>=0&&ny<=1};
    };
    window.__morrowTestImpact=(opts={})=>{
      const key=opts.weapon||'pulse',w=weapons[key]||{};
      spawnImpact({weapon:key,kind:opts.kind||w.kind||'bolt',x:finite(opts.x,cameraX),y:finite(opts.y,cameraY),color:w.color||opts.color,blast:finite(opts.blast,w.blast||0)});
    };
    window.__morrowTestMuzzle=(opts={})=>{
      const key=opts.weapon||'pulse',w=weapons[key]||{},dir=finite(opts.dir,0),life=finite(opts.life,900);
      muzzles.push({x:finite(opts.x,cameraX),y:finite(opts.y,cameraY),vx:Math.cos(dir)*120,vy:Math.sin(dir)*120,kind:key,life,max:life,color:w.color||opts.color});
    };
    window.__morrowTestRenderState=()=>({canvas_width:canvas.width,canvas_height:canvas.height,view:[W,H],quality:quality.level,dpr:window.devicePixelRatio,resource_spawns:resourceSpawns.length,resources:resources.length,screen_shake:screenShake,camera_shake:cameraShake,camera_kick:[Math.round(cameraKickX),Math.round(cameraKickY)],explosion_flash:explosionFlash,hit_confirm:hitConfirm,kill_confirm:killConfirm,muzzles:muzzles.map(({x,y,kind})=>({x,y,kind})),recoil:[...weaponRecoil.keys()],brief:briefShots.length,rings:rings.length,particles:particles.length,smoke:particles.filter(p=>p.smoke).length,low_effects:displaySettings.lowEffects,draw_ms:Math.round(drawCostMs*100)/100,terrain_builds:terrainBuilds,walk:{on:walk.on,x:walk.x,y:walk.y,off:Math.hypot(walk.offX,walk.offY),jitter:stateJitter}});
    window.__morrowTestWalk=()=>{const p=localPlayer(),at=p&&renderPoint(p);return p?{at:performance.now(),frame:frameNo,frameAt,shown:at,server:{x:p.x,y:p.y},on:walk.on,off:Math.hypot(walk.offX,walk.offY),silent:performance.now()-stateAt}:null};
    window.__morrowTestBlocked=(x,y)=>blocked(x,y);
    window.__morrowTestTriggerExplosion=({x,y,blast=72}={})=>{
      const xx=finite(x,cameraX),yy=finite(y,cameraY),seed=Math.floor(Math.random()*32),color='#e2a33e',power=1.5;
      rings.push({x:xx,y:yy,life:660,max:660,color,r:blast*.56*power,kind:'seeker',blast,power,seed,layer:'main'});
      rings.push({x:xx,y:yy,life:420,max:420,color:'#fff0a9',r:blast*.9*power,kind:'seeker',blast,power:power*1.08,seed:seed+7,layer:'outer'});
      rings.push({x:xx,y:yy,life:240,max:240,color:'#ffb653',r:blast*.3*power,kind:'seeker',blast:blast*.45,power,seed:seed+13,layer:'core'});
      burst(xx,yy,color,42,'seeker');
      const shakeScale=triggerExplosionFeedback(xx,yy,blast,15,22);
      triggerExplosionFlash(.72);
      return shakeScale;
    };
    window.__morrowTestMinimapShown=player=>minimapShouldShow(player);
    window.__morrowTestPlayers=()=>players.map(p=>({id:p.id,x:p.x,y:p.y,dead:!!p.dead,dead_for:p.dead_for}));
    // Dev-only: inject a synthetic pilot so the progression HUD can be
    // inspected without having to stage a real fight.
    window.__morrowTestInjectPlayer=(patch={})=>{
      const injected={id:'test-pilot',name:'TestPilot',hue:'#e6c96f',skin:'wayfinder',
        x:cameraX+120,y:cameraY,angle:0,hp:100,max_hp:100,armor:0,max_armor:100,score:0,
        kills:0,deaths:0,level:1,xp:0,xp_to_next:60,xp_start:0,stat_points:0,upgrades:{},
        dead:false,dead_for:0,corpse_angle:0,hidden:false,...patch};
      players=[...players.filter(p=>p.id!==injected.id),injected];
      return injected.id;
    };
    window.__morrowTestRemovePlayer=(playerId='test-pilot')=>{players=players.filter(p=>p.id!==playerId)};
  }
  function updateCamera(dt=1/60){
    const own=localPlayer(),viewHalfW=W/(2*CAMERA_ZOOM),viewHalfH=H/(2*CAMERA_ZOOM);
    const inside=(value,half,size,before=0,after=0)=>half*2>=size?size/2:Math.max(half-before,Math.min(size-half+after,value));
    if(!started&&!replayMode){
      // Lobby backdrop: a slow drift over the selected map.
      const t=stillPlease?.matches?0:performance.now()/1000;
      cameraX=inside(WORLD_W/2+Math.sin(t*.05+.9)*860,viewHalfW,WORLD_W);cameraY=inside(WORLD_H/2+Math.sin(t*.067+.4)*500,viewHalfH,WORLD_H);return;
    }
    let p=own;
    if(spectatorMode){
      const alive=players.filter(player=>!player.dead&&Number.isFinite(player.x)&&Number.isFinite(player.y));
      p=alive.find(player=>player.id===spectatorId)||alive[0]||null;
      spectatorId=p?.id||null;spectatorTarget=p||null;
    }else if(own?.dead){
      // The body stays where it fell, so the camera holds on it briefly before
      // switching to a living pilot.
      if(performance.now()-ownDeathAt<CORPSE_LINGER_MS){
        p=own;spectatorTarget=null;spectatorId=null;
      }else{
        const alive=players.filter(player=>player.id!==own.id&&!player.dead&&Number.isFinite(player.x)&&Number.isFinite(player.y));
        p=alive.find(player=>player.id===spectatorId)||alive.sort((a,b)=>Math.hypot(a.x-cameraX,a.y-cameraY)-Math.hypot(b.x-cameraX,b.y-cameraY))[0]||own;
        spectatorId=p?.id===own.id?null:p?.id||null;spectatorTarget=p?.id===own.id?null:p;
      }
    }else{spectatorTarget=null;spectatorId=null;ownDeathAt=0}
    const point=p&&Number.isFinite(p.x)&&Number.isFinite(p.y)?renderPoint(p,frameAt):{x:WORLD_W/2,y:WORLD_H/2};
    window.MorrowAudio?.setListener(point.x,point.y);
    const mouseBiasX=Math.max(-1,Math.min(1,(mouse.x-W/2)/(W*.5)));
    const mouseBiasY=Math.max(-1,Math.min(1,(mouse.y-H/2)/(H*.5)));
    const targetX=inside(point.x+mouseBiasX*CAMERA_MOUSE_LOOK_AHEAD,viewHalfW,WORLD_W,0,phoneRight);
    const targetY=inside(point.y+mouseBiasY*CAMERA_MOUSE_LOOK_AHEAD-phoneShift,viewHalfH,WORLD_H,phoneTop,phoneBottom);
    // Time-based easing: the camera follows equally fast at 30 and 144 fps.
    const pull=Math.hypot(point.x-cameraX,point.y-cameraY)>900?1:1-Math.exp(-dt*12);
    cameraX+=(targetX-cameraX)*pull;cameraY+=(targetY-cameraY)*pull;
  }
  function screenToWorld(x,y){return{x:Math.max(0,Math.min(WORLD_W,cameraX+(x-W/2)/CAMERA_ZOOM)),y:Math.max(0,Math.min(WORLD_H,cameraY+(y-H/2)/CAMERA_ZOOM))}}
  function visibleRect(x,y,w=0,h=0,padding=64){
    const left=cameraX-W/(2*CAMERA_ZOOM)-padding,right=cameraX+W/(2*CAMERA_ZOOM)+padding;
    const top=cameraY-H/(2*CAMERA_ZOOM)-padding,bottom=cameraY+H/(2*CAMERA_ZOOM)+padding;
    return x+w>=left&&x<=right&&y+h>=top&&y<=bottom;
  }
  function toast(message){ui.toast.textContent=message;ui.toast.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>ui.toast.classList.remove('show'),1900)}
  function loadDisplaySettings(){
    for(const key of Object.keys(displaySettings)){
      const stored=localStorage.getItem('morrow-fields-'+key);
      if(stored!==null){
        if(key==='minimapScale'||key==='volume'){const numeric=Number.parseFloat(stored);displaySettings[key]=Number.isFinite(numeric)?numeric:(key==='volume'?.35:1)}
        else displaySettings[key]=stored==='true';
      }
    }
    applyDisplaySettings();
  }
  function applyDisplaySettings(){
    document.body.classList.toggle('low-effects',displaySettings.lowEffects);
    document.body.classList.toggle('hide-minimap',!displaySettings.minimap);
    document.body.classList.toggle('hide-loadout',!displaySettings.weapons);
    document.body.classList.toggle('hide-chat',!displaySettings.chat);
    document.body.classList.toggle('hide-perf',!displaySettings.perf);
    document.documentElement.style.setProperty('--mini-scale',String(displaySettings.minimapScale));
    window.MorrowAudio?.setVolume(displaySettings.volume);
    for(const [key,value] of Object.entries(displaySettings)){
      const input=document.querySelector('#option-'+key.replace(/[A-Z]/g,match=>'-'+match.toLowerCase()));if(input)input.checked=value;
      if(key==='minimapScale'&&input){input.value=String(value);const output=document.querySelector('#option-minimap-scale-value');if(output)output.textContent=Math.round(value*100)+'%'}
      if(key==='volume'&&input){input.value=String(value);const output=document.querySelector('#option-volume-value');if(output)output.textContent=Math.round(value*100)+'%'}
    }
    if(ui.settings)ui.settings.setAttribute('aria-expanded',String(!ui.optionsPanel?.classList.contains('hidden')));
  }
  function setDisplaySetting(key,value){
    if(!(key in displaySettings))return;
    displaySettings[key]=key==='minimapScale'?Math.max(.75,Math.min(1.4,Number(value)||1)):key==='volume'?Math.max(0,Math.min(1,Number(value)||0)):Boolean(value);
    localStorage.setItem('morrow-fields-'+key,String(displaySettings[key]));applyDisplaySettings();
  }
  function ensureAudio(){
    if(window.MorrowAudio){window.MorrowAudio.unlock();window.MorrowAudio.setVolume(displaySettings.volume);return}
    if(audioContext)return audioContext.resume().catch(()=>{});
    const AudioCtor=window.AudioContext||window.webkitAudioContext;if(!AudioCtor)return;
    try{audioContext=new AudioCtor();audioContext.resume().catch(()=>{})}catch{}
  }
  function playSound(type,kind='pulse'){
    if(!audioContext||displaySettings.volume<=0)return;
    const now=performance.now();
    if(type==='shot'&&now-audioLastShotAt<45)return;
    if(type==='shot')audioLastShotAt=now;
    const start=audioContext.currentTime,osc=audioContext.createOscillator(),gain=audioContext.createGain();
    const missile=MISSILE_KINDS.has(kind),explosion=type==='explosion';
    osc.type=explosion?'sawtooth':missile?'triangle':'square';
    const base=explosion?75:missile?150:260;
    osc.frequency.setValueAtTime(base*(.92+Math.random()*.16),start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(35,base*(explosion?.32:.58)),start+(explosion?.22:.06));
    gain.gain.setValueAtTime(Math.max(.001,displaySettings.volume*(explosion?.22:.055)),start);
    gain.gain.exponentialRampToValueAtTime(.001,start+(explosion?.24:.07));
    osc.connect(gain);gain.connect(audioContext.destination);osc.start(start);osc.stop(start+(explosion?.25:.08));
  }
  // Every sound goes through here. audio.js synthesises them; the plain beep
  // only covers a page that was served without it.
  function sfx(name,options={}){
    if(window.MorrowAudio){window.MorrowAudio.play(name,options);return}
    if(name==='shot'||name==='explosion')playSound(name,options.kind||options.weapon);
  }
  function recordReplayState(message){
    if(!started)return;
    replayFrames.push({
      at:Math.round(performance.now()-startedAt),
      players:(message.players||[]).map(player=>({id:player.id,name:player.name,x:player.x,y:player.y,hp:player.hp,max_hp:player.max_hp,angle:player.angle,hue:player.hue,score:player.score,kills:player.kills,deaths:player.deaths,weapon:player.weapon,skin:player.skin,team:player.team,is_zombie:player.is_zombie,dead:player.dead})),
      projectiles:(message.projectiles||[]).map(projectile=>({id:projectile.id,owner:projectile.owner,x:projectile.x,y:projectile.y,vx:projectile.vx,vy:projectile.vy,weapon:projectile.weapon,kind:projectile.kind,damage:projectile.damage,blast:projectile.blast})),
    });
    if(replayFrames.length>MAX_REPLAY_FRAMES)replayFrames.splice(0,replayFrames.length-MAX_REPLAY_FRAMES);
  }
  function downloadReplay(){
    if(!replayFrames.length){toast('No combat footage to save yet');return}
    const payload={version:1,game:'Morrow Fields',room,map,mode,created_at:new Date().toISOString(),frames:replayFrames};
    const url=URL.createObjectURL(new Blob([JSON.stringify(payload)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='morrow-fields-replay-'+(room||'match')+'.json';link.click();URL.revokeObjectURL(url);toast('Replay saved');
  }
  // Leftovers on the field that belong to one match only.
  function clearStage(){walk.on=false;motion.clear();ghosts=[];remains=[];scorches=[];window.MorrowAudio?.setAmbience(started?map:null)}
  function resetLobbyHud(){
    players=[];previousPlayers=new Map();projectiles=[];pickups=[];pickupSpawns=[];resources=[];resourceSpawns=[];flags={};teamScores={'0':0,'1':0};winner=null;spectatorId=null;spectatorTarget=null;spectatorMode=false;privatePlayer=null;privateVotedMap=null;lastStateMessage=null;
    particles=[];rings=[];muzzles=[];briefShots=[];damageNumbers=[];projectileTrails.clear();previousProjectileIds.clear();weaponRecoil.clear();cameraShake=0;screenShake=0;explosionFlash=0;damageFlash=0;hitConfirm=0;killConfirm=0;cameraKickX=0;cameraKickY=0;clearStage();rackSignature='';
    document.querySelector('#weapon-list')?.replaceChildren();
    ui.health.style.width='100%';ui.healthNumber.textContent='100 / 100';if(ui.armor)ui.armor.style.width='0%';if(ui.energy)ui.energy.style.width='100%';ui.score.textContent='0000';ui.kills.textContent='0';ui.deaths.textContent='0';ui.timer.textContent='00:00';ui.dash.style.width='100%';syncAbilities();ui.upgradePoints.textContent='Stat points 0 · +2 per level · Space to confirm';ui.confirmUpgrade.disabled=true;ui.weapon.textContent='PULSE NEEDLE';ui.ammo.textContent='∞';ui.info.textContent='BOLT / 28 DMG';ui.reloadStatus?.classList.add('hidden');ui.reloadStatus?.classList.remove('empty');if(ui.reloadFill)ui.reloadFill.style.setProperty('--reload-progress','0%');if(ui.reloadLabel)ui.reloadLabel.textContent='0.0s';ui.pilotCount.textContent='1 / '+roomCapacity;ui.mapName.textContent=(maps[selectedMap]?.name||selectedMap||'MOSSWOOD').split(' ')[0].toUpperCase();ui.deathBanner.classList.add('hidden');ui.matchResult?.classList.add('hidden');ui.copyRoom.classList.add('hidden');if(ui.levelBadge)ui.levelBadge.textContent='LV 1';if(ui.xpFill)ui.xpFill.style.width='0%';if(ui.xpLabel)ui.xpLabel.textContent='0 / 60 XP';
  }
  function formatReplayTime(milliseconds){
    const total=Math.max(0,Math.floor(milliseconds/1000)),minutes=Math.floor(total/60),seconds=String(total%60).padStart(2,'0');
    return minutes+':'+seconds;
  }
  function syncReplayControls(){
    if(!ui.replayControls)return;
    ui.replayControls.classList.toggle('hidden',!replayMode);if(ui.replayToggle)ui.replayToggle.textContent=replayPaused?'Resume':'Pause';
    if(ui.replaySeek){ui.replaySeek.max=String(Math.max(1,Math.ceil(replayDuration)));ui.replaySeek.value=String(Math.max(0,Math.min(replayDuration,replayElapsed)))}
    if(ui.replayTime)ui.replayTime.textContent=formatReplayTime(replayElapsed)+' / '+formatReplayTime(replayDuration);
  }
  function seekReplay(milliseconds){
    if(!replayMode||!replayData)return;
    const frames=replayData.frames||[];clearTimeout(replayStopTimer);replayStopTimer=null;replayElapsed=Math.max(0,Math.min(replayDuration,Number(milliseconds)||0));replayFrameIndex=0;
    while(replayFrameIndex+1<frames.length&&frames[replayFrameIndex+1].at<=replayElapsed)replayFrameIndex+=1;
    renderReplayFrame(frames[replayFrameIndex]||frames[0]||{});replayLastAt=performance.now();syncReplayControls();syncHud();draw(1/60,undefined,true);
    if(!replayPaused&&!replayLoopActive){replayLoopActive=true;requestAnimationFrame(replayLoop)}
  }
  function toggleReplayPause(){
    if(!replayMode)return;
    replayPaused=!replayPaused;replayLastAt=performance.now();clearTimeout(replayStopTimer);replayStopTimer=null;syncReplayControls();toast(replayPaused?'Replay paused':'Replay resumed');
  }
  function stopReplay(){
    clearTimeout(replayStopTimer);replayStopTimer=null;replayMode=false;replayData=null;replayFrame=null;replayElapsed=0;replayLastAt=0;replayFrameIndex=0;replayDuration=0;replayPaused=false;replayLoopActive=false;started=false;clearInterval(inputTimer);clearInterval(pingTimer);resetLobbyHud();map=selectedMap;mode=selectedMode;modeName='Normal Deathmatch';document.body.classList.remove('in-match','replay-mode');ui.replayControls?.classList.add('hidden');ui.start.classList.remove('hidden');ui.state.textContent='WAITING FOR PILOTS';ui.status.textContent='Replay ended';startIdle();
  }
  function renderReplayFrame(frame){
    // The same frame stays up for several repaints. Swapping it in each time
    // would restart every glide and play the match back in 20 Hz steps.
    if(frame===replayFrame)return;
    const gap=Math.abs((frame.at||0)-(replayFrame?.at||0));replayFrame=frame;
    previousPlayers=new Map(players.map(player=>[player.id,player]));
    players=frame.players||[];projectiles=frame.projectiles||[];pickups=[];pickupSpawns=[];flags={};teamScores={'0':0,'1':0};winner=null;
    stateAt=performance.now();stateIntervalMs=gap>0&&gap<250?gap:50;
  }
  function replayLoop(now){
    if(!replayMode||!replayData)return;
    if(!onBeat(now)){requestAnimationFrame(replayLoop);return}
    const frames=replayData.frames||[],passed=Math.max(0,Math.min(120,now-replayLastAt));
    if(!replayPaused)replayElapsed=Math.min(replayDuration,replayElapsed+passed);
    replayLastAt=now;
    while(replayFrameIndex+1<frames.length&&frames[replayFrameIndex+1].at<=replayElapsed)replayFrameIndex+=1;
    renderReplayFrame(frames[replayFrameIndex]||frames[0]||{});updatePerf(now);syncHud();draw(Math.min(.04,passed/1000),now);
    syncReplayControls();
    if(!replayPaused&&frames.length&&replayFrameIndex>=frames.length-1&&replayElapsed>=replayDuration){replayLoopActive=false;toast('Replay finished');clearTimeout(replayStopTimer);replayStopTimer=setTimeout(()=>{if(replayMode)stopReplay()},900);return}
    requestAnimationFrame(replayLoop);
  }
  async function loadReplayFile(file){
    if(!file)return;
    try{
      if(started&&!replayMode&&socket?.readyState===WebSocket.OPEN){toast('Return to the lobby before loading a local replay');if(ui.replayFile)ui.replayFile.value='';return}
      if(replayMode)stopReplay();
      const payload=JSON.parse(await file.text());
      if(!Array.isArray(payload.frames)||!payload.frames.length)throw Error('empty replay');
      replayData=payload;replayFrameIndex=0;replayElapsed=0;replayDuration=Math.max(0,...payload.frames.map(frame=>Math.max(0,Number(frame.at)||0)));replayLastAt=performance.now();replayPaused=false;replayLoopActive=true;replayMode=true;started=true;id=payload.frames[0].players?.[0]?.id||null;map=payload.map||'tidal';mode=payload.mode||'normal';modeName='Local replay';
      ui.start.classList.add('hidden');document.body.classList.add('in-match','replay-mode');ui.state.textContent='LOCAL REPLAY';ui.status.textContent='Playing local replay';syncReplayControls();requestAnimationFrame(replayLoop);
    }catch{toast('Invalid replay file or unsupported format')}
    if(ui.replayFile)ui.replayFile.value='';
  }
  function showFeed(message){const box=document.querySelector('#feed'),line=document.createElement('div');line.className='feed-item';line.textContent=message;box.prepend(line);setTimeout(()=>line.remove(),4400)}
  // Sparks. ``force`` throws them clear of a fireball; ``back`` is the angle a
  // bullet came from, so chips fly off the wall towards the shooter.
  function burst(x,y,color,count=8,kind='pulse',force=1,back=null){
    if(displaySettings.lowEffects)count=Math.max(1,Math.ceil(count*.28));
    const base=color||'#ffffff';
    const palette=[base,tone(base,.42),tone(base,-.28),'#fff3c9'];
    for(let i=0;i<count;i++){
      const a=back===null?Math.random()*Math.PI*2:back+(Math.random()+Math.random()-1)*1.5,s=(24+Math.random()*115)*force,life=(150+Math.random()*180)*(force>1.5?1.7:1);
      particles.push({x:Math.round(x),y:Math.round(y),vx:Math.cos(a)*s,vy:Math.sin(a)*s,
        life,max:life*1.1,color:palette[Math.floor(Math.random()*palette.length)],r:1+Math.floor(Math.random()*2)});
    }
    if(particles.length>MAX_PARTICLES)particles.splice(0,particles.length-MAX_PARTICLES);
  }
  function spawnImpact(old){
    const style=old.weapon||old.kind||'pulse';
    const look=lookFor(old),tint=projectileTint(old)||'#ffffff';
    const missile=MISSILE_KINDS.has(old.kind)||MISSILE_KINDS.has(style),power=missile?1.5:1;
    const blast=old.blast||0,explosionLife=blast?(missile?600:480):360,seed=Math.floor(Math.random()*32);
    // Every weapon pops with its own footprint: needles flash a tight ring,
    // shards barely mark the ground, rockets hand over to the blast effect.
    // Lobbed blasts have no missile shockwave, so their single ring has to
    // carry the visible radius on its own.
    const ringR=blast?(missile?blast*.56*power:blast*.82):(look.ring??8);
    if(ringR>0)rings.push({x:old.x,y:old.y,life:explosionLife,max:explosionLife,color:tint,r:ringR,kind:style,blast,power,seed,layer:'main'});
    burst(old.x,old.y,tint,blast?(missile?34:22):(look.hit??7),style,blast?4.4:1.7,blast||!old.vx&&!old.vy?null:Math.atan2(-old.vy,-old.vx));
    if(blast)addScorch(old.x,old.y,blast);
    if(blast&&!missile){
      const strength=Math.min(30,11+blast*.28);
      triggerExplosionFeedback(old.x,old.y,blast,Math.min(24,strength),Math.min(30,strength*1.2));
      spawnSmoke(old.x,old.y,blast);
    }
    if(missile&&blast){
      const strength=Math.min(46,16+blast*.34);
      const shakeScale=triggerExplosionFeedback(old.x,old.y,blast,Math.min(34,strength),Math.min(46,strength*1.25));
      // The white-out used to ignore distance, so a rocket on the far side of
      // the map blinded you as hard as one in your face.
      triggerExplosionFlash(Math.min(.9,.3+blast/190)*shakeScale);
      spawnSmoke(old.x,old.y,blast);
      rings.push({x:old.x,y:old.y,life:460,max:460,color:tone(tint,.55),r:blast*.9*power,kind:style,blast,power:power*1.08,seed:seed+7,layer:'outer'});
      rings.push({x:old.x,y:old.y,life:260,max:260,color:tone(tint,.12),r:blast*.3*power,kind:style,blast:blast*.45,power,seed:seed+13,layer:'core'});
    }
  }
  function updateFeed(items=[]){for(const item of items)if(item.id>latestFeedId){latestFeedId=item.id;showFeed(item.content)}}
  // Peak-based so one close blast always dominates, but a second blast stacks
  // on top instead of being discarded: overlapping fights read as a continuous
  // rumble rather than a single twitch.
  function triggerCameraShake(amount){
    const scaled=displaySettings.lowEffects?amount*.35:amount;
    cameraShake=Math.min(46,Math.max(cameraShake,scaled)+scaled*.22);
  }
  function triggerScreenShake(amount){
    const scaled=displaySettings.lowEffects?amount*.42:amount;
    screenShake=Math.min(60,Math.max(screenShake,scaled)+scaled*.22);
  }
  function triggerExplosionFlash(amount){explosionFlash=Math.max(explosionFlash,displaySettings.lowEffects?amount*.5:amount)}
  // Tremor model. Two rules:
  //   1. Only what you can see shakes you. A blast off-screen is silent no
  //      matter how big it is -- the camera is your eardrum.
  //   2. Inside the view the shake falls off with distance from the camera, so
  //      a rocket in your face hits far harder than one at the screen edge.
  // Distance is measured from the camera rather than the pilot so the rule also
  // holds while spectating.
  function explosionShakeScale(x,y,blast){
    if(!Number.isFinite(x)||!Number.isFinite(y))return 0;
    if(!visibleRect(x,y,0,0,140))return 0;
    const radius=Math.max(1,Number(blast)||1);
    // Distance from the view, but the camera clamps at the map edge while the
    // pilot keeps walking into the corner, so a point-blank rocket would read
    // as "half a screen away". Take whichever is nearer.
    const subject=spectatorTarget||localPlayer();
    let distance=Math.hypot(cameraX-x,cameraY-y);
    if(subject&&Number.isFinite(subject.x)&&Number.isFinite(subject.y)){
      distance=Math.min(distance,Math.hypot(subject.x-x,subject.y-y));
    }
    const reach=Math.max(620,radius*8);
    const t=Math.min(1,distance/reach);
    // Pure falloff: once the blast is beyond the reach the shake is exactly
    // zero, so a distant explosion never leaves a residual tremor behind.
    return Math.pow(1-t,1.8);
  }
  function triggerExplosionFeedback(x,y,blast,cameraAmount,screenAmount){
    const scale=explosionShakeScale(x,y,blast);
    triggerCameraShake(cameraAmount*scale);triggerScreenShake(screenAmount*scale);
    // The shockwave also shoves the view away from the blast, which reads as
    // "I got launched" even though the camera itself never leaves the pilot.
    const me=localPlayer();
    if(me&&Number.isFinite(me.x)&&Number.isFinite(me.y)){
      const dx=me.x-x,dy=me.y-y,d=Math.hypot(dx,dy)||1;
      const push=Math.min(30,10+blast*.09)*scale;
      cameraKickX+=dx/d*push;cameraKickY+=dy/d*push;
    }
    return scale;
  }
  // Rising smoke left behind by a blast: slow, expanding, low-contrast puffs.
  function spawnSmoke(x,y,blast){
    if(displaySettings.lowEffects)return;
    // Off-screen smoke is invisible but still burns a particle slot for 1.5s.
    if(!visibleRect(x,y,blast*2,blast*2,90))return;
    const count=Math.max(7,Math.round(blast*.15));
    for(let i=0;i<count;i++){
      const a=Math.random()*Math.PI*2,r=Math.sqrt(Math.random())*blast*.7,life=950+Math.random()*750;
      particles.push({
        x:Math.round(x+Math.cos(a)*r),y:Math.round(y+Math.sin(a)*r*.72),
        vx:(Math.random()-.5)*30,vy:-16-Math.random()*34,
        // Smoke is what the fire leaves behind, so it shows up late.
        life,max:life,wait:230,
        color:'#9a9586',r:6+Math.random()*6,
        grow:.05,smoke:true,tone:'smoke',frame:i%4
      });
    }
  }
  function updateWeaponRecoil(dt){
    for(const [owner,kick] of weaponRecoil){
      const next=kick*Math.exp(-dt*22);
      if(next<.08)weaponRecoil.delete(owner);else weaponRecoil.set(owner,next);
    }
  }
  function updateDamageFeedback(dt){damageFlash=Math.max(0,damageFlash-dt*2.8);hitConfirm=Math.max(0,hitConfirm-dt*5.5);killConfirm=Math.max(0,killConfirm-dt*2.4);screenShake=Math.max(0,screenShake-dt*38);explosionFlash=Math.max(0,explosionFlash-dt*4.6);cameraKickX*=Math.exp(-dt*9);cameraKickY*=Math.exp(-dt*9)}
  function updatePerf(now){
    fpsFrames+=1;
    if(now-fpsWindowAt<500)return;
    const span=now-fpsWindowAt;
    fpsValue=Math.round(fpsFrames*1000/span);
    // Measured throughput, not the interval the server advertises: this is the
    // number that actually explains a choppy session.
    stateRate=Math.round(stateMsgs*1000/span);
    fpsFrames=0;stateMsgs=0;fpsWindowAt=now;governQuality(now);
    if(ui.perf)ui.perf.textContent='FPS '+fpsValue+' · RTT '+(pingValue?pingValue+'ms':'--')+' · NET '+stateRate+'/s';
  }
  function renderMatchResult(winnerId){
    if(!ui.matchResult||resultShown)return;
    resultShown=true;
    const teamWinner=(mode==='team_dm'||mode==='ctf')&&(winnerId==='0'||winnerId==='1');
    const victor=players.find(p=>p.id===winnerId);
    ui.matchResultTitle.textContent=winnerId==='draw'?'Draw':teamWinner?(winnerId==='0'?'Tide Squad wins':'Ember Squad wins'):(victor?victor.name+' wins':'Battle over');
    ui.matchResultSubtitle.textContent=modeName+' · '+players.length+' pilots';
    ui.matchResultRows.replaceChildren();
    [...players].sort((a,b)=>b.score-a.score).slice(0,8).forEach((player,index)=>{
      const row=document.createElement('div');row.className='match-result-row'+(player.id===id?' me':'');
      const rank=document.createElement('b');rank.textContent=String(index+1).padStart(2,'0');
      const name=document.createElement('span');name.textContent=(player.is_bot?'✳ ':'')+player.name;
      const stats=document.createElement('small'),more=document.createElement('i');more.textContent=' · '+player.kills+' kills · '+player.deaths+' downs';stats.append(player.score+' pts',more);
      row.append(rank,name,stats);ui.matchResultRows.append(row);
    });
    ui.matchResult.classList.remove('hidden');
  }
  function renderMapVote(message){
    if(!ui.mapVote||!winner)return;
    ui.mapVote.replaceChildren();
    const votes=message.map_votes||{};
    Object.entries(maps).forEach(([mapId,definition])=>{
      const button=document.createElement('button');button.type='button';button.className='map-vote-button'+(message.voted_map===mapId?' selected':'');
      button.textContent=(definition.name||mapId)+' · '+(votes[mapId]||0);
      button.addEventListener('click',()=>{send({type:'vote_map',map:mapId});if(ui.mapVoteStatus)ui.mapVoteStatus.textContent='Voted: '+(definition.name||mapId)+', waiting for other pilots';});
      ui.mapVote.append(button);
    });
    if(ui.mapVoteStatus){
      const timer=Number.isFinite(message.map_vote_in)&&message.map_vote_in>0?' · '+message.map_vote_in.toFixed(1)+'s until auto-start':'';
      ui.mapVoteStatus.textContent=message.voted_map?'Voted: '+(maps[message.voted_map]?.name||message.voted_map)+timer:'Pick the next map; the match starts once every pilot votes'+timer;
    }
    if(ui.mapVoteProgressFill){const remaining=Number(message.map_vote_in)||0;ui.mapVoteProgressFill.style.width=Math.max(0,Math.min(100,remaining/15*100))+'%'}
  }
  function recoilFor(kind){return MISSILE_KINDS.has(kind)?12:kind==='rail'?9:kind==='scatter'?6:4}
  // Writing the same text again would still lay the HUD out and paint it anew.
  function setText(node,value){const text=String(value);if(node.textContent!==text)node.textContent=text}
  let scoreboardKey='';
  function updateScoreboard(){
    const humans=players.filter(p=>!p.is_bot).length;
    setText(ui.pilotCount,humans+' / '+roomCapacity);
    setText(ui.mapName,(maps[map]?.name||map||'MOSSWOOD').split(' ')[0].toUpperCase());
    const rows=document.querySelector('#score-rows'),ranked=[...players].sort((a,b)=>b.score-a.score);
    const key=JSON.stringify([mode,id,ranked.map(p=>[p.id,p.name,p.is_bot,p.hue,p.score,p.lives,p.captures,p.deaths])]);
    if(key===scoreboardKey&&rows.childElementCount===ranked.length)return;
    scoreboardKey=key;rows.replaceChildren();
    ranked.forEach(p=>{
      const row=document.createElement('div');row.className='score-row'+(p.id===id?' me':'');
      const name=document.createElement('span');name.textContent=(p.is_bot?'✳ ':'')+p.name;
      const score=document.createElement('b');score.textContent=p.score;
      const deaths=document.createElement('span');
      deaths.textContent=mode==='duel'?String(p.lives)+' lives':mode==='ctf'?String(p.captures)+' flags':String(p.deaths)+' D';
      row.append(name,score,deaths);rows.append(row);
    });
    const miniRows=document.querySelector('#mini-rows');miniRows.replaceChildren();
    ranked.slice(0,4).forEach(p=>{
      const row=document.createElement('div');row.className='mini-row'+(p.id===id?' me':'');
      const dot=document.createElement('i');dot.style.background=p.hue;
      const name=document.createElement('span');name.textContent=(p.is_bot?'✳ ':'')+p.name;
      const score=document.createElement('b');score.textContent=p.score;
      row.append(dot,name,score);miniRows.append(row);
    });
  }
  function ownedWeapons(player=localPlayer()){
    const owned=new Set(player?.owned_weapons||['pulse']);
    return WEAPON_KEYS.filter(key=>owned.has(key));
  }
  function updateWeaponRack(player=localPlayer()){
    if(!player)return;
    const owned=ownedWeapons(player),signature=owned.join('|');
    const list=document.querySelector('#weapon-list');
    if(signature!==rackSignature){
      rackSignature=signature;list.replaceChildren();
      owned.forEach((key,index)=>{
        const button=document.createElement('button');button.type='button';button.className='weapon-slot';
        button.dataset.weapon=key;button.title=weapons[key]?.name||key;
        const slot=document.createElement('kbd');slot.className='slot-key';slot.textContent=weapons[key]?.slot||String(index+1);
        const icon=document.createElement('canvas');icon.className='weapon-glyph';icon.width=56;icon.height=28;
        icon.setAttribute('aria-hidden','true');
        drawWeaponIcon(icon,key);
        const copy=document.createElement('span');copy.className='weapon-copy';
        const name=document.createElement('b');name.textContent=weapons[key]?.name||key;
        const ammo=document.createElement('small');ammo.className='weapon-ammo';
        copy.append(name,ammo);button.append(slot,icon,copy);
        button.addEventListener('click',()=>chooseWeapon(key));list.append(button);
      });
      fitCanvas();
    }
    for(const button of list.querySelectorAll('.weapon-slot')){
      const key=button.dataset.weapon,ammo=player.ammo?.[key];
      const reloadRemaining=Math.max(0,Number(ammo?.reload_remaining)||0),reloadDuration=Math.max(.01,Number(weapons[key]?.reload)||.01);
      const switchRemaining=Math.max(0,Number(player.switch_remaining)||0);
      button.classList.toggle('active',key===player.weapon);
      button.classList.toggle('switching',key===player.weapon&&switchRemaining>.02);
      button.classList.toggle('reloading',reloadRemaining>.02);
      button.style.setProperty('--reload-progress',Math.max(0,Math.min(1,1-reloadRemaining/reloadDuration)).toFixed(3));
      const ammoLabel=!ammo||ammo.mag<0?'∞':ammo.mag+' / '+ammo.reserve;
      setText(button.querySelector('.weapon-ammo'),ammoLabel);
      button.setAttribute('aria-label',(weapons[key]?.slot||key)+' '+(weapons[key]?.name||key)+' '+ammoLabel);
    }
  }
  // A duel has no bots: until a second pilot comes there is nobody to fight.
  const awaitingRival=()=>mode==='duel'&&!spectatorMode&&players.length<2;
  const liveLabel=()=>spectatorMode?'SPECTATING':awaitingRival()?'WAITING FOR RIVAL':'LIVE FRONTIER';
  function applyState(message){
    lastStateMessage=message;
    let freshRound=false;
    if(Number.isFinite(message.round_number)&&message.round_number!==roundNumber){
      if(roundNumber!==null){
        freshRound=true;
        privatePlayer=null;privateVotedMap=null;latestFeedId=0;lastHitId=null;ownDeathAt=0;
        clearTimeout(damageTimer);ui.damageDirection.classList.add('hidden');
        projectileTrails.clear();previousProjectileIds.clear();projectiles=[];briefShots=[];particles=[];rings=[];damageNumbers=[];dashReadyAt=0;
        ui.state.textContent=liveLabel();toast('New match · Levels and upgrades reset');
      }
      roundNumber=message.round_number;
    }
    roundRemaining=Number.isFinite(message.round_remaining)?message.round_remaining:null;
    roundElapsed=Number(message.round_elapsed)||0;
    if(Object.prototype.hasOwnProperty.call(message,'voted_map'))privateVotedMap=message.voted_map;
    if(message.map&&maps[message.map])map=message.map;room=message.room||room;
    // Bodies, scorch marks and the old map's wind belong to the last round.
    if(freshRound)clearStage();
    if(message.mode)mode=message.mode;
    if(Number.isFinite(message.capacity))roomCapacity=message.capacity;
    if(Number.isFinite(message.state_interval_ms))stateIntervalMs=message.state_interval_ms;
    modeName=message.mode_name||modeName;flags=message.flags||{};teamScores=message.team_scores||teamScores;
    if(message.winner&&!winner){
      winner=message.winner;sfx('match_end',{own:true});
      const victor=players.find(p=>p.id===winner);
      const teamWinner=(mode==='team_dm'||mode==='ctf')?
        (winner==='0'?'TIDE TEAM':winner==='1'?'EMBER TEAM':null):null;
      showFeed('MATCH COMPLETE · '+(teamWinner||(victor?victor.name:winner)));
      ui.state.textContent='MATCH COMPLETE';
    }
    const previousOwned=new Set(localPlayer()?.owned_weapons||[]);
    const previousHealth=new Map(players.map(player=>[player.id,{hp:player.hp,x:player.x,y:player.y,kills:player.kills,score:player.score,weapon:player.weapon,dead:player.dead}]));
    const arrived=performance.now(),late=Math.abs(arrived-stateAt-stateIntervalMs);
    if(late<1000)stateJitter+=(late-stateJitter)*.1;
    // Everyone glides on from where they are drawn now, so no snapshot can jerk them.
    previousPlayers=new Map(players.map(p=>{const at=renderPoint(p);return[p.id,{...p,x:at.x,y:at.y}]}));
    const previousById=new Map(players.map(player=>[player.id,player]));
    const wirePlayers=message.players||players;
    const wireMe=wirePlayers.find(player=>player.id===id);
    if(hasOwnerPrivateFields(wireMe))privatePlayer=privatePlayerFields(wireMe);
    const mergedPlayers=message.players_compact
      ? wirePlayers.map(player=>({...previousById.get(player.id),...player}))
      : wirePlayers;
    const incomingPlayers=mergedPlayers.map(player=>player.id===id&&privatePlayer?{...player,...privatePlayer}:player);
    const mine=incomingPlayers.find(player=>player.id===id),located=Number.isFinite(mine?.x)&&Number.isFinite(mine?.y);
    // Big rooms share one public state, and that hides you in tall grass even
    // from yourself. Keep your own walk until the private patch arrives.
    if(mine&&!located&&!mine.dead&&walk.on){mine.x=walk.x;mine.y=walk.y}
    players=incomingPlayers;
    if(mode==='duel'&&!winner&&ui.state.textContent!==liveLabel()){ui.state.textContent=liveLabel();if(players.length>1)toast('Your rival is here')}
    updateInputInterval();
    recordReplayState({...message,players:incomingPlayers});
    if(message.winner){renderMatchResult(message.winner);renderMapVote({...message,voted_map:privateVotedMap})}
    else if(winner){winner=null;resultShown=false;ui.matchResult?.classList.add('hidden')}
    const me=localPlayer();
    if(located)checkWalk();
    const previousMe=previousHealth.get(id);
    if(me?.dead&&!previousMe?.dead)ownDeathAt=performance.now();
    const spent=[...spentShots(message.projectiles||[]),...(message.spent||[])];
    creditHits(message.projectiles||[],spent,previousHealth,me);
    if(me&&previousMe&&me.kills>previousMe.kills){killConfirm=1;triggerCameraShake(3);sfx('kill',{own:true})}
    for(const player of players){
      const old=previousById.get(player.id);
      if(old?.dead&&!player.dead&&Number.isFinite(old.x)){remains.push({p:old,x:old.x,y:old.y,life:7000});if(remains.length>12)remains.shift()}
    }
    ownSounds(me,previousById.get(id),previousMe);
    combatFeedback(me);
    if(me)for(const weapon of ownedWeapons(me))if(!previousOwned.has(weapon)&&weapon!=='pulse'){
      toast('Picked up '+(weapons[weapon]?.name||weapon));
    }
    const fired=new Set(),nextIds=new Set(),oldBullets=new Map(projectiles.map(b=>[b.id,b])),oldSpawns=new Map(pickupSpawns.map(marker=>[marker.id,marker])),oldResourceSpawns=new Map(resourceSpawns.map(marker=>[marker.id,marker])),now=performance.now();
    for(const bullet of message.projectiles||[]){
      nextIds.add(bullet.id);
      const style=bullet.weapon||bullet.kind||'pulse';
      let trail=projectileTrails.get(bullet.id);
      if(!trail){
        trail={points:[],born:performance.now(),kind:style,...leaveGun(bullet,me,fired)};
        projectileTrails.set(bullet.id,trail);
      }
      const old=oldBullets.get(bullet.id);
      const jump=old&&Number.isFinite(old.x)&&Number.isFinite(old.y)
        ?Math.hypot(bullet.x-old.x,bullet.y-old.y):0;
      if(jump>260){
        // A portal jump should never paint a false trail across the whole map.
        trail.points=[];
        const color=map==='ember'?'#d98cff':map==='glass'?'#77e4f0':'#9cf4c2';
        rings.push({x:old.x,y:old.y,life:260,max:260,color,r:18,kind:'prism',blast:0,power:1,seed:bullet.id,layer:'portal'});
        rings.push({x:bullet.x,y:bullet.y,life:360,max:360,color,r:25,kind:'prism',blast:0,power:1,seed:bullet.id+7,layer:'portal'});
        burst(old.x,old.y,color,displaySettings.lowEffects?2:7,'prism');
        burst(bullet.x,bullet.y,color,displaySettings.lowEffects?2:7,'prism');
      }else if(old)trail.points.push({x:old.x,y:old.y,at:now});
      trail.points.push({x:bullet.x,y:bullet.y,at:now});
      if(trail.points.length>9)trail.points.shift();
    }
    // Into a wall or a rival at arm's length: such a shot was over before any state
    // could show it. Fire it now, and leave it for a moment where it ended.
    for(const shot of message.spent||[]){leaveGun(shot,me,fired);if(!shot.blast)briefShots.push({...shot,until:now+70})}
    for(const old of spent){
      spawnImpact(old);projectileTrails.delete(old.id);
      if(old.blast)sfx('explosion',{x:old.x,y:old.y,weapon:old.weapon,kind:old.kind,strength:old.blast/70});
      else if(!lookFor(old).fire&&!lookFor(old).beam)sfx('impact',{x:old.x,y:old.y,weapon:old.weapon,kind:old.kind});
    }
    const nextSpawns=message.pickup_spawns||[];
    for(const marker of nextSpawns){
      const previous=oldSpawns.get(marker.id);
      if(!previous||previous.available||!marker.available)continue;
      const color=weapons[marker.weapon]?.color||'#d5bd68';
      burst(marker.x,marker.y,color,displaySettings.lowEffects?3:9,marker.weapon);
      rings.push({x:marker.x,y:marker.y,life:420,max:420,color,r:22,kind:marker.weapon,blast:0,power:1,seed:marker.id});
      const me=localPlayer();if(me&&Number.isFinite(me.x)&&Math.hypot(me.x-marker.x,me.y-marker.y)<150)toast((weapons[marker.weapon]?.name||marker.weapon)+' restocked');
    }
    const nextResourceSpawns=message.resource_spawns||[];
    for(const marker of nextResourceSpawns){
      const previous=oldResourceSpawns.get(marker.id);
      if(!previous||previous.available||!marker.available)continue;
      const color=marker.kind==='health'?'#ef7473':'#73c7e4';
      burst(marker.x,marker.y,color,displaySettings.lowEffects?4:12,marker.kind==='health'?'flare':'prism');
      rings.push({x:marker.x,y:marker.y,life:500,max:500,color,r:26,kind:marker.kind==='health'?'flare':'prism',blast:0,power:1,seed:marker.id});
      const me=localPlayer();if(me&&Number.isFinite(me.x)&&Math.hypot(me.x-marker.x,me.y-marker.y)<150)toast(marker.kind==='health'?'Health pack respawned':'Armor respawned');
    }
    if(rings.length>MAX_RINGS)rings.splice(0,rings.length-MAX_RINGS);
    if(muzzles.length>MAX_MUZZLES)muzzles.splice(0,muzzles.length-MAX_MUZZLES);
    previousProjectileIds=nextIds;projectiles=message.projectiles||[];pickups=message.pickups||[];pickupSpawns=nextSpawns;resources=message.resources||[];resourceSpawns=nextResourceSpawns;stateAt=arrived;
    updateFeed(message.feed);
  }
  // What everybody notices when a gun goes off: the kick, the flash and the noise.
  function leaveGun(bullet,me,fired){
    const style=bullet.weapon||bullet.kind||'pulse';
    // Your shots leave the gun where you see it, then settle on their true line.
    const own=bullet.owner===id&&walk.on&&me&&Number.isFinite(me.x),sx=own?walk.x+walk.offX-me.x:0,sy=own?walk.y+walk.offY-me.y:0;
    weaponRecoil.set(bullet.owner,Math.max(weaponRecoil.get(bullet.owner)||0,recoilFor(bullet.kind||style)));
    const speed=Math.hypot(bullet.vx,bullet.vy)||1,ux=bullet.vx/speed,uy=bullet.vy/speed;
    const owner=players.find(p=>p.id===bullet.owner);
    const mx=sx+(owner&&Number.isFinite(owner.x)?owner.x+ux*40:bullet.x-ux*5);
    const my=sy+(owner&&Number.isFinite(owner.y)?owner.y+uy*40+3:bullet.y-uy*5);
    // One flash and one report per trigger pull, however many pellets fly.
    if(!fired.has(bullet.owner)){
      fired.add(bullet.owner);muzzles.push({x:mx,y:my,vx:bullet.vx,vy:bullet.vy,kind:style,life:85,max:85,color:bullet.color});
      sfx('shot',{x:mx,y:my,weapon:style,kind:bullet.kind,own:bullet.owner===id});
    }
    return{sx,sy};
  }
  // Shots that left the stream since the last snapshot, moved to where they ended.
  function spentShots(current){
    const alive=new Set(current.map(shot=>shot.id));
    return projectiles.filter(shot=>!alive.has(shot.id)).map(shot=>{
      if(shot.kind==='arc'&&Math.hypot(shot.target_x-shot.x,shot.target_y-shot.y)<60)return{...shot,x:shot.target_x,y:shot.target_y,victim:null};
      const end=traceShot(shot,stateIntervalMs/1000*1.3);return{...shot,x:end.x,y:end.y,victim:end.victim};
    });
  }
  // The stream carries health, not who took it. Match every loss to the shot
  // that ended on that pilot, so your own hits get a marker and a number.
  function creditHits(current,spent,previousHealth,me){
    const now=performance.now(),landed=[...spent].sort((a,b)=>(b.owner===id)-(a.owner===id));
    for(const player of players){
      const old=previousHealth.get(player.id);if(!old||old.dead||!Number.isFinite(player.hp)||player.hp>=old.hp)continue;
      const x=Number.isFinite(player.x)?player.x:old.x,y=Number.isFinite(player.y)?player.y:old.y,damage=Math.max(0,Math.round(old.hp-player.hp)),own=player.id===id;
      if(own){damageFlash=Math.min(.8,damageFlash+.22+damage/130);triggerCameraShake(Math.min(9,2.4+damage*.12));sfx('hurt',{own:true,strength:Math.min(1.5,damage/40)})}
      if(!Number.isFinite(x)||!Number.isFinite(y)||damage<1)continue;
      const shot=landed.find(s=>s.victim===player.id||s.hits?.includes(player.id)||s.blast&&Math.hypot(x-s.x,y-s.y)<s.blast+24)
        // Piercing rounds and beams outlive the hit.
        ||current.find(s=>s.owner!==player.id&&Math.hypot(x-s.x,y-s.y)<70);
      const mine=!own&&shot?.owner===id;
      motionOf(player.id).hitAt=now;burst(x,y-8,'#ff8a72',displaySettings.lowEffects?2:6);
      if(mine){hitConfirm=1;sfx('hit',{own:true,x,y,strength:Math.min(1.5,damage/40)})}
      if(displaySettings.lowEffects)continue;
      // Rapid weapons add up into one number instead of spraying digits.
      const open=damageNumbers.find(item=>item.victim===player.id&&item.mine===mine&&item.max-item.life<340);
      if(open){open.value+=damage;open.life=open.max;open.x=x;open.y=y;open.size=Math.min(21,open.size+.6);continue}
      damageNumbers.push({victim:player.id,mine,x,y,dx:(Math.random()-.5)*30,value:damage,life:760,max:760,color:own?'#ff8b74':mine?damage>=50?'#ffc94d':'#fff0bd':'#b9c1c4',size:own||mine?damage>=50?18:15:11});
      if(damageNumbers.length>60)damageNumbers.shift();
    }
  }
  // Sounds about yourself, read from what changed between two snapshots.
  function ownSounds(me,before,health){
    if(!me||!before||!health||spectatorMode)return;
    if(me.dead&&!health.dead){sfx('death',{own:true});return}
    if(!me.dead&&health.dead){sfx('respawn',{own:true});return}
    if(me.level>before.level){sfx('levelup',{own:true});rings.push({x:me.x,y:me.y,life:520,max:520,color:'#ffe27a',r:46,kind:'pulse',blast:0,power:1,seed:1})}
    // Repair costs energy, a health pack does not.
    if(me.hp>before.hp+8)sfx(before.energy-me.energy>15?'repair':'health',{own:true});
    if((me.stat_points||0)<(before.stat_points||0))sfx('upgrade',{own:true});
    if(me.armor>before.armor+8)sfx('armor',{own:true});
    if((me.owned_weapons?.length||0)>(before.owned_weapons?.length||0))sfx('pickup',{own:true});
    if(me.weapon!==before.weapon)sfx('switch',{own:true});
    if(me.shielded&&!before.shielded)sfx('shield',{own:true});
    if(Math.hypot(me.x-before.x,me.y-before.y)>260)sfx('portal',{own:true});
    const ammo=me.ammo?.[me.weapon],last=before.ammo?.[me.weapon];
    if(me.weapon===before.weapon&&ammo&&last){if(ammo.reload_remaining>0&&!(last.reload_remaining>0))sfx('reload_start',{own:true,weapon:me.weapon});else if(!(ammo.reload_remaining>0)&&last.reload_remaining>0)sfx('reload_done',{own:true,weapon:me.weapon})}
  }
  function applyPrivateState(message){
    if(!message)return;
    const wasDead=localPlayer()?.dead;
    if(Array.isArray(message.players)){
      const previousById=new Map(players.map(player=>[player.id,player]));
      players=message.players.map(player=>({...previousById.get(player.id),...player}));
      checkWalk();
    }
    if(!message.player)return;
    privatePlayer=privatePlayerFields(message.player);
    if(Object.prototype.hasOwnProperty.call(message,'voted_map'))privateVotedMap=message.voted_map;
    const index=players.findIndex(player=>player.id===privatePlayer.id);
    if(index>=0)players[index]={...players[index],...privatePlayer};
    else players.push(privatePlayer);
    if(localPlayer()?.dead&&!wasDead)ownDeathAt=performance.now();
    if(lastStateMessage?.winner)renderMapVote({...lastStateMessage,voted_map:privateVotedMap});
    combatFeedback(localPlayer());
  }
  let resumeToken=null;
  function finishDisconnected(reason='Connection lost. Check your network and rejoin the room.'){
    started=false;cancelAnimationFrame(animationFrameId);animationFrameId=null;clearTimeout(reconnectTimer);reconnectTimer=null;clearInterval(inputTimer);clearInterval(pingTimer);resetLobbyHud();document.body.classList.remove('in-match','spectator-mode');ui.start.classList.remove('hidden');ui.startButton.disabled=false;if(ui.watchRoom)ui.watchRoom.disabled=false;ui.status.textContent=reason;ui.state.textContent='LINK LOST';ui.copyRoom.classList.add('hidden');reconnectAttempts=0;
    clearTimeout(damageTimer);ui.damageDirection.classList.add('hidden');connectLobbyChat();startIdle();
  }
  function scheduleReconnect(){
    if(intentionalSocketClose||!room){finishDisconnected();return}
    if(testReconnectMode){
      window.__morrowTestReconnects=(window.__morrowTestReconnects||0)+1;
    }
    const attempt=reconnectAttempts++;
    if(attempt>=6){finishDisconnected();ui.status.textContent='Reconnect failed. Check your network and enter the room again.';return}
    const delay=Math.min(5000,500*Math.pow(2,attempt));
    ui.state.textContent='RECONNECTING';
    ui.status.textContent='Connection interrupted, reconnecting in '+(delay/1000).toFixed(1)+'s ('+(attempt+1)+'/6)…';
    clearTimeout(reconnectTimer);reconnectTimer=setTimeout(()=>{reconnectTimer=null;if(started){ui.room.value=room;join(true)}},delay);
  }
  function join(reconnecting=false){
    if(started&&!reconnecting)return;
    joinError='';ui.createRoom.classList.add('hidden');
    if(!reconnecting){clearTimeout(reconnectTimer);reconnectTimer=null;reconnectAttempts=0;intentionalSocketClose=false;resumeToken=null}
    ensureAudio();
    ui.startButton.disabled=true;if(ui.watchRoom)ui.watchRoom.disabled=true;ui.status.textContent=spectatorMode?'Joining spectator channel…':'Connecting to the relay network…';
    if(lobbySocket){const previous=lobbySocket;lobbySocket=null;previous.close()}
    socket=openTransport('arena',wsUrl());
    const currentSocket=socket;
    if(testReconnectMode){
      window.__morrowTestDisconnect=()=>{intentionalSocketClose=false;currentSocket.close()};
    }
    socket.onopen=()=>{intentionalSocketClose=false;send({type:'join',client_id:CLIENT_ID,resume_token:reconnecting?resumeToken:null,name:ui.name.value,room:ui.room.value,map:selectedMap,mode:selectedMode,skin:selectedSkin,spectator:spectatorMode})};
    socket.onmessage=e=>{let message;try{message=JSON.parse(e.data)}catch{return}handle(message)};
    socket.onerror=()=>{if(socket===currentSocket)ui.status.textContent='Relay network unavailable. Retrying…'};
    socket.onclose=()=>{
      if(socket!==currentSocket)return;
      if(joinError){ui.startButton.disabled=false;if(ui.watchRoom)ui.watchRoom.disabled=false;connectLobbyChat();return}
      if(started&&!intentionalSocketClose){clearInterval(inputTimer);clearInterval(pingTimer);scheduleReconnect();return}
      if(started)finishDisconnected();
      else {ui.startButton.disabled=false;if(ui.watchRoom)ui.watchRoom.disabled=false;joinError='Could not reach the game service. Check your network and try again.';ui.status.textContent=joinError;connectLobbyChat()}
      intentionalSocketClose=false;
    };
  }
  // First screen stays a three-field form; everything else is one click away.
  ui.toggleAdvanced?.addEventListener('click',()=>{
    const card=ui.toggleAdvanced.closest('.lobby-card');
    const compact=card.classList.toggle('compact');
    ui.toggleAdvanced.setAttribute('aria-expanded',String(!compact));
    ui.toggleAdvanced.textContent=compact?'More options ▾':'Hide options ▴';
  });
  function renderProfileCard(profile){
    if(!ui.profileLine||!profile)return;
    const games=Number(profile.matches)||0;
    ui.profileLine.textContent='Career: '+games+' matches · '+(Number(profile.kills)||0)+' kills · best match level '+(Number(profile.level)||1);
    ui.profileLine.classList.remove('hidden');
  }
  async function loadProfileCard(){
    if(!ui.profileLine)return;
    try{
      const response=await fetch('/api/arena/profile/'+encodeURIComponent(CLIENT_ID));
      if(!response.ok)return;
      renderProfileCard(await response.json());
    }catch{}
  }
  loadProfileCard();
  function handle(message){
    if(message&&message.type==='state')stateMsgs+=1;
    if(message.type==='welcome'){
      reconnectAttempts=0;resumeToken=message.resume_token||null;roundNumber=null;lastHitId=null;
      cancelAnimationFrame(animationFrameId);animationFrameId=null;clearInterval(pingTimer);
      id=message.id;spectatorMode=Boolean(message.spectator);renderProfileCard(message.profile);maps=message.maps||{};weapons=message.weapons||{};map=message.map||'tidal';room=message.room;
      privatePlayer=null;privateVotedMap=Object.prototype.hasOwnProperty.call(message,'voted_map')?message.voted_map:null;lastStateMessage=null;
      winner=null;resultShown=false;pingValue=0;damageFlash=0;hitConfirm=0;cameraKickX=0;cameraKickY=0;spectatorId=null;replayFrames=[];ui.matchResult?.classList.add('hidden');cameraShake=0;screenShake=0;explosionFlash=0;weaponRecoil.clear();projectileTrails.clear();previousProjectileIds.clear();projectiles=[];particles=[];rings=[];muzzles=[];briefShots=[];damageNumbers=[];resources=[];resourceSpawns=[];players=[];
      privatePlayer=privatePlayerFields((message.players||[]).find(player=>player.id===id));
      started=true;document.body.classList.toggle('spectator-mode',spectatorMode);document.body.classList.add('in-match');startedAt=last=fpsWindowAt=performance.now();fpsFrames=stateMsgs=0;quality.restUntil=Math.max(quality.restUntil,startedAt+3000);latestFeedId=0;clearStage();warmSprites();applyState(message);
      ui.start.classList.add('hidden');ui.copyRoom.classList.toggle('hidden',spectatorMode);
      history.replaceState(null,'',location.pathname+'?room='+encodeURIComponent(room));
      ui.state.textContent=liveLabel();ui.status.textContent=spectatorMode?'Spectating '+room:'Joined '+room;
      ui.copyRoom.querySelector('b').textContent=room;clearInterval(roomTimer);
      clearInterval(inputTimer);inputTimer=null;updateInputInterval();pingTimer=setInterval(sendPing,2000);syncHud();updateScoreboard();animationFrameId=requestAnimationFrame(loop);canvas.focus();toast(spectatorMode?'Entered spectator channel '+room:awaitingRival()?'Send a friend the invite link to start the duel':'Joined room '+room);
    }else if(message.type==='state')applyState(message);
    else if(message.type==='private')applyPrivateState(message);
    else if(message.type==='pong'&&Number.isFinite(message.sent))pingValue=Math.max(0,Math.round(performance.now()-message.sent));
    else if(message.type==='error'){
      joinError={room_full:'Room is full. Try again later or create a new room.',room_missing:'This room has closed. Ask your friend for a new invite or create a new room.',match_ended:'This match has ended. Wait for your friend to start the next one and try again.',room_required:'Enter the room code from your friend before spectating.',room_invalid:'Invalid room code. Copy the invite link from your friend again.'}[message.code]||message.message||'Could not join. Try again in a moment.';
      if(started)finishDisconnected(joinError);else ui.status.textContent=joinError;
      ui.startButton.disabled=false;if(ui.watchRoom)ui.watchRoom.disabled=false;
      ui.createRoom.classList.toggle('hidden',!ui.room.value.trim());intentionalSocketClose=true;socket?.close();
    }
  }
  function sendInput(){
    if(!started||spectatorMode)return;
    if(guideIsOpen()){send({type:'input',x:0,y:0,fire:false,aiming:false,alt_fire:false});return}
    const go=moveIntent(),aim=screenToWorld(mouse.x,mouse.y);
    const secondMode=keys.has('y')&&Boolean(weapons[localPlayer()?.weapon||'']?.alternate);
    send({type:'input',x:go.x,y:go.y,aim_x:aim.x,aim_y:aim.y,fire:mouse.down||secondMode,aiming:keys.has('f'),alt_fire:secondMode});
  }
  function moveIntent(){
    if(guideIsOpen())return{x:0,y:0};
    const stick=Math.hypot(touch.moveX,touch.moveY)>.2?touch:{moveX:0,moveY:0};
    const dx=(keys.has('d')||keys.has('arrowright')?1:0)-(keys.has('a')||keys.has('arrowleft')?1:0)+stick.moveX;
    const dy=(keys.has('s')||keys.has('arrowdown')?1:0)-(keys.has('w')||keys.has('arrowup')?1:0)+stick.moveY;
    const length=Math.hypot(dx,dy),scale=length>1?1/length:1;
    return{x:dx*scale,y:dy*scale};
  }
  // Report a key the moment it changes: the walk so far belongs to the old keys.
  function steer(change){advanceWalk();change();if(started)sendInput()}
  const dashCooldown=()=>Math.max(360,1800-(localPlayer()?.upgrades?.swift||0)*180);
  function useAbility(ability){
    if(!started||spectatorMode)return;
    if(ability!=='dash'){send({type:'ability',ability});return}
    // The server dashes along the last keys it heard, so send those first.
    advanceWalk();sendInput();send({type:'ability',ability});
    const now=performance.now();
    if(!walk.on||now<dashReadyAt)return;
    const go=moveIntent(),aim=screenToWorld(mouse.x,mouse.y),still=Math.hypot(go.x,go.y)<.01;
    const dx=still?aim.x-walk.x:go.x,dy=still?aim.y-walk.y:go.y,length=Math.hypot(dx,dy)||1;
    walk.dashX=dx/length;walk.dashY=dy/length;walk.dashUntil=now+WALK.dashMs;walk.hopUntil=now+450;
    dashReadyAt=now+dashCooldown();sfx('dash',{own:true});
  }
  function updateInputInterval(){
    const humans=players.reduce((total,player)=>total+(player.is_bot?0:1),0);
    const nextInterval=humans>=8&&humans<16?11:25;
    if(spectatorMode){clearInterval(inputTimer);inputTimer=null;return}
    if(inputTimer&&inputIntervalMs===nextInterval)return;
    clearInterval(inputTimer);inputIntervalMs=nextInterval;
    if(started)inputTimer=setInterval(sendInput,inputIntervalMs);
  }
  function sendPing(){if(started)send({type:'ping',sent:performance.now()})}
  function cycleSpectator(direction){
    const own=localPlayer();if(!spectatorMode&&!own?.dead)return;
    const alive=players.filter(player=>player.id!==(own?.id||'')&&!player.dead&&Number.isFinite(player.x)&&Number.isFinite(player.y));
    if(!alive.length)return;
    const index=Math.max(0,alive.findIndex(player=>player.id===spectatorId));
    spectatorId=alive[(index+direction+alive.length)%alive.length].id;
  }
  function chooseWeapon(weapon){
    if(!ownedWeapons().includes(weapon)){toast('Pick up this weapon on the map first');return}
    if(localPlayer()?.weapon===weapon)return;
    send({type:'weapon',weapon});document.querySelectorAll('.weapon-slot').forEach(b=>b.classList.toggle('active',b.dataset.weapon===weapon));
  }
  const UPGRADE_KEYS=['vitality','velocity','amplify','regeneration','tenacity','rapid','swift','penetration'];
  const MAX_UPGRADE_TIER=8;
  const UPGRADE_META={
    vitality:{label:'Reinforced Hull',hint:'Max health +20',key:'V'},
    velocity:{label:'Thrusters',hint:'Move speed +16',key:'X'},
    amplify:{label:'Ammo Amplifier',hint:'Bullet damage +12%',key:'C'},
    regeneration:{label:'Regen Pod',hint:'Heal 0.6 per second',key:'B'},
    tenacity:{label:'Tenacity Plating',hint:'Damage taken -4%',key:'G'},
    rapid:{label:'Rapid Reload',hint:'Fire rate +6% / reload -8%',key:'T'},
    swift:{label:'Swift Dash',hint:'Dash cooldown -0.18s',key:'F'},
    penetration:{label:'Penetrator Core',hint:'Bullet pierce +1',key:'P'},
  };
  function selectUpgrade(upgrade){
    if(!UPGRADE_KEYS.includes(upgrade))return;
    selectedUpgrade=upgrade;
    document.querySelectorAll('[data-upgrade]').forEach(button=>{
      const selected=button.dataset.upgrade===upgrade;
      button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));
    });
  }
  function buyUpgrade(upgrade=selectedUpgrade){
    selectUpgrade(upgrade);
    if(!started)return;
    if((localPlayer()?.stat_points??localPlayer()?.skill_points??0)<1){toast('No stat points available');return}
    send({type:'upgrade',upgrade:selectedUpgrade});
  }
  // Shield and repair as the server sees them: seconds to wait, and how far along.
  // The bar moves in steps of a fiftieth, about one pixel, and is left alone between.
  function syncAbilities(waits){
    for(const tile of ui.slowAbilities){
      const [left,done]=waits?.[tile.dataset.ability]||[0,1],wait=left>0?String(Math.ceil(left)):'',width=wait?Math.floor(done*50)*2+'%':'100%';
      if((tile.dataset.wait||'')!==wait){if(wait)tile.dataset.wait=wait;else delete tile.dataset.wait}
      const fill=tile.querySelector('.cooldown i');if(fill.style.width!==width)fill.style.width=width;
    }
  }
  function syncHud(){
    const p=localPlayer();if(!p){if(spectatorMode){ui.deathBanner.classList.add('hidden');setText(ui.pilotCount,players.filter(v=>!v.is_bot).length+' / '+roomCapacity);setText(ui.mapName,(maps[map]?.name||map||'MOSSWOOD').split(' ')[0].toUpperCase());setText(ui.weapon,'Spectator mode');setText(ui.ammo,'—');setText(ui.info,spectatorTarget?'Target: '+spectatorTarget.name+' · [ ] to switch':'Choose a spectator target');}return;}
    const maximum=Math.max(1,Number(p.max_hp)||(100+(p.upgrades?.vitality||0)*20));
    ui.health.style.width=Math.max(0,Math.min(100,p.hp/maximum*100))+'%';
    setText(ui.healthNumber,Math.max(0,p.hp)+' / '+maximum);
    if(ui.armor)ui.armor.style.width=Math.max(0,Math.min(100,(p.armor||0)/(p.max_armor||100)*100))+'%';
    if(ui.energy)ui.energy.style.width=Math.max(0,Math.min(100,(p.energy??0)))+'%';
    ui.deathBanner.classList.toggle('hidden',!p.dead);
    if(p.dead)setText(ui.deathStatus,'Respawning in '+Math.ceil(p.respawn_in||0)+'s'+(spectatorTarget?' · spectating '+spectatorTarget.name+' · [ ] to switch':''));
    combatFeedback(p);
    setText(ui.score,String(p.score||0).padStart(4,'0'));setText(ui.kills,p.kills||0);setText(ui.deaths,p.deaths||0);
    // ---- progression HUD: level, XP bar and unspent stat points -----------
    const level=Math.max(1,Number(p.level)||1);
    const xp=Math.max(0,Number(p.xp)||0);
    const xpToNext=Math.max(1,Number(p.xp_to_next)||1);
    const levelStart=Number.isFinite(p.xp_start)?Number(p.xp_start):Math.max(0,xp-(xp%xpToNext));
    const statPoints=Math.max(0,Number(p.stat_points??p.skill_points??0));
    if(ui.levelBadge)setText(ui.levelBadge,'LV '+level);
    if(ui.xpFill){
      const ratio=Math.max(0,Math.min(1,(xp-levelStart)/xpToNext));
      ui.xpFill.style.width=(ratio*100)+'%';
      setText(ui.xpLabel,Math.max(0,Math.round(xp-levelStart))+' / '+xpToNext+' XP');
    }
    setText(ui.upgradePoints,'Stat points '+statPoints+' · +2 per level · Space to confirm');
    ui.confirmUpgrade.disabled=statPoints<1;
    document.querySelectorAll('[data-upgrade]').forEach(button=>{
      const key=button.dataset.upgrade;
      const tier=Number(p.upgrades?.[key]||0);
      const badge=button.querySelector('.upgrade-tier');
      if(badge)setText(badge,tier+'/8');
      button.classList.toggle('maxed',tier>=8);
      const meta=UPGRADE_META[key];
      if(meta)button.title=meta.label+' · '+meta.hint+' (1 point per level, currently '+tier+'/'+MAX_UPGRADE_TIER+')';
    });
    setText(ui.pilotCount,players.filter(v=>!v.is_bot).length+' / '+roomCapacity);
    setText(ui.mapName,(maps[map]?.name||map||'MOSSWOOD').split(' ')[0].toUpperCase());
    const w=weapons[p.weapon]||weapons.pulse||{};
    updateWeaponRack(p);
    const switchRemaining=Math.max(0,Number(p.switch_remaining)||0);
    ui.weapon.classList.toggle('switching',switchRemaining>.02);
    setText(ui.weapon,(w.name||p.weapon||'PULSE NEEDLE').toUpperCase());
    const ammo=p.ammo?.[p.weapon];setText(ui.ammo,!ammo||ammo.mag<0||ammo.mag>1000?'∞':ammo.mag+' / '+ammo.reserve);
    const reloadRemaining=Math.max(0,Number(ammo?.reload_remaining)||0),reloadDuration=Math.max(.01,Number(w.reload)||.01),noReserve=Boolean(ammo&&ammo.mag===0&&ammo.reserve===0);
    if(ui.reloadStatus&&ui.reloadFill&&ui.reloadLabel){
      const reloading=reloadRemaining>.02;
      ui.reloadStatus.classList.toggle('hidden',!reloading&&!noReserve);ui.reloadStatus.classList.toggle('empty',!reloading&&noReserve);
      ui.reloadFill.style.setProperty('--reload-progress',(reloading?Math.max(0,Math.min(100,(1-reloadRemaining/reloadDuration)*100)):0)+'%');
      setText(ui.reloadLabel,reloading?'Reloading '+reloadRemaining.toFixed(1)+'s':'No reserve ammo');
    }
    const weaponInfo=w.kind==='heal_beam'?'HEAL BEAM / '+(w.damage||0)+' HP · SELF '+(w.self_heal||0):
      (w.kind||'pulse').toUpperCase()+' / '+(w.damage||0)+' DMG'+(w.alternate?(p.alternate_fire?' · ENERGY ORB':' · HOLD Y'):'');
    setText(ui.info,switchRemaining>.02?'Switching '+switchRemaining.toFixed(1)+'s · '+weaponInfo:weaponInfo);

    const now=performance.now();ui.dash.style.width=Math.max(0,Math.min(100,100-(dashReadyAt-now)/dashCooldown()*100))+'%';syncAbilities(p.abilities);
    const elapsed=replayMode?Math.floor(replayElapsed/1000):Math.max(0,Math.ceil(roundRemaining!==null?roundRemaining:roundElapsed));
    ui.timer.title=roundRemaining!==null?'Time left in this match':'Time elapsed in this match';
    setText(ui.timer,String(Math.floor(elapsed/60)).padStart(2,'0')+':'+String(elapsed%60).padStart(2,'0'));
  }
  // ===== Renderer ==========================================================
  // scene.js paints a map once and sprites.js paints every figure once. Per
  // frame we only place prepared images, so the cost stays flat however
  // detailed the art is.
  //
  //   device px = view.ox + world px * view.s
  //
  // Static art (ground tiles, wall tops, foliage) is resampled once for the
  // exact device scale and then copied 1:1. That keeps every art pixel the
  // same size on any window while the camera glides. A frame resamples only a
  // few pieces; the others are drawn straight from the art until their turn, so
  // a new window size or a new corner of the map never makes the game wait.
  const Scene=window.MorrowScene,Art=window.MorrowSprites,PX=Scene.ART,TILE=512;
  const view={s:1,ox:0,oy:0};
  const tiles=new Map(),sceneCache=new Map(),sceneJobs=new Set(),motion=new Map();
  const quality={level:0,mean:60,slow:0,good:0,trial:null,restUntil:0,rest:30000};
  const resampler=document.createElement('canvas'),lightMap=document.createElement('canvas'),lightCtx=lightMap.getContext('2d');
  let scene=null,sceneDef=null,sceneWorker=null,frameNo=0,frameAt=0,spare=0,poses=[],ghosts=[],remains=[],scorches=[],motes=[],vignette=null,idleId=null,idleAt=0;
  // Light over each map. White means "as painted"; lamps, shots and blasts add
  // brightness back on top, which is what makes them feel hot.
  const MOOD={tidal:{sky:'#93abc4',mote:'firefly'},glass:{sky:'#d8cdbd',mote:'pollen'},ember:{sky:'#a08ba6',mote:'leaf'}};
  const mood=()=>MOOD[map]||MOOD.tidal;
  const soft=(from,to,rate,dt)=>from+(to-from)*(1-Math.exp(-dt*rate));
  const snap=value=>Math.round(value*view.s)/view.s;
  const deviceSpace=()=>ctx.setTransform(1,0,0,1,0,0);
  const worldSpace=()=>ctx.setTransform(view.s,0,0,view.s,view.ox,view.oy);
  const screenSpace=()=>{const k=canvas.width/W;ctx.setTransform(k,0,0,k,0,0)};
  // Place a sprite by its centre, at the shared 2 world px per art px density.
  function put(image,x,y,size=1){const w=image.artW*PX*size,h=image.artH*PX*size;ctx.drawImage(image,x-w/2,y-h/2,w,h)}
  function lamp(target,color,x,y,radius,alpha){
    if(alpha<=.01||!visibleRect(x,y,0,0,radius))return;
    target.globalAlpha=Math.min(1,alpha);target.drawImage(Art.glow(color),x-radius,y-radius,radius*2,radius*2);
  }

  // --- the map ---------------------------------------------------------------
  const sceneKeyOf=(mapId,def)=>mapId+JSON.stringify([def.obstacles,def.water,def.bridges,def.cover,def.portals]);
  function invalidateTerrain(){tiles.clear()}
  // The lobby bakes maps on a worker so the form never stutters.
  function bakeAhead(mapId,done){
    const def=maps[mapId];if(!def)return;
    const key=sceneKeyOf(mapId,def);
    if(sceneCache.has(key)){done?.(sceneCache.get(key));return}
    if(sceneJobs.has(key))return;
    sceneJobs.add(key);
    try{
      if(!sceneWorker){
        sceneWorker=new Worker('/arena/scene.js');
        sceneWorker.onerror=()=>{sceneWorker=null;sceneJobs.clear()};
        sceneWorker.onmessage=event=>{
          const {key:ready,scene:baked}=event.data;sceneJobs.delete(ready);
          if(!sceneCache.has(ready)){sceneCache.set(ready,baked);terrainBuilds+=1}
          paintPreviews();
        };
      }
      sceneWorker.postMessage({key,id:mapId,def});
    }catch{sceneJobs.delete(key)}
  }
  function ensureScene(){
    const def=maps[map];if(!def)return null;
    if(scene&&sceneDef===def)return scene;
    const key=sceneKeyOf(map,def);let baked=sceneCache.get(key);
    if(!baked){
      if(!started){bakeAhead(map);if(sceneJobs.has(key))return scene=sceneDef=null}
      baked=Scene.bake(map,def);sceneCache.set(key,baked);terrainBuilds+=1;
    }
    if(scene!==baked){scene=baked;tiles.clear();scorches=[];motes=[]}
    sceneDef=def;return scene;
  }
  // Enlarge without smoothing first, then reduce once to the exact scale:
  // pixels stay square and equal, and nothing looks blurred.
  function resample(target,image,ax,ay,aw,ah,k,dx,dy){
    const x0=Math.max(0,Math.floor(ax)-1),y0=Math.max(0,Math.floor(ay)-1),x1=Math.min(image.width,Math.ceil(ax+aw)+1),y1=Math.min(image.height,Math.ceil(ay+ah)+1);
    if(x1<=x0||y1<=y0)return;
    const n=Math.max(1,Math.ceil(k-.001)),w=(x1-x0)*n,h=(y1-y0)*n;
    // The clear margin keeps leftovers of the previous piece out of the last row.
    if(resampler.width<w+4)resampler.width=w+4;if(resampler.height<h+4)resampler.height=h+4;
    const temp=resampler.getContext('2d');temp.imageSmoothingEnabled=false;temp.clearRect(0,0,w+4,h+4);
    temp.drawImage(image,x0,y0,x1-x0,y1-y0,0,0,w,h);
    target.imageSmoothingEnabled=true;
    target.drawImage(resampler,0,0,w,h,dx+(x0-ax)*k,dy+(y0-ay)*k,(x1-x0)*k,(y1-y0)*k);
  }
  function groundTile(col,row){
    const key=col*4096+row,known=tiles.get(key);
    if(known){known.used=frameNo;return known.image}
    if(spare<1)return null;spare-=1;
    const image=document.createElement('canvas');image.width=image.height=TILE;
    const g=image.getContext('2d',{alpha:false}),k=view.s*PX;
    g.fillStyle=scene.void;g.fillRect(0,0,TILE,TILE);
    resample(g,scene.ground,col*TILE/k,row*TILE/k,TILE/k,TILE/k,k,0,0);
    tiles.set(key,{image,used:frameNo});return image;
  }
  function drawGround(){
    deviceSpace();
    const left=Math.floor(-view.ox/TILE),top=Math.floor(-view.oy/TILE),right=Math.floor((canvas.width-1-view.ox)/TILE),bottom=Math.floor((canvas.height-1-view.oy)/TILE);
    for(let row=top;row<=bottom;row++)for(let col=left;col<=right;col++){
      const image=groundTile(col,row),x=view.ox+col*TILE,y=view.oy+row*TILE,side=TILE/(view.s*PX);
      if(image){ctx.drawImage(image,x,y);continue}
      ctx.fillStyle=scene.void;ctx.fillRect(x,y,TILE,TILE);
      ctx.imageSmoothingEnabled=false;ctx.drawImage(scene.ground,col*side,row*side,side,side,x,y,TILE,TILE);ctx.imageSmoothingEnabled=true;
    }
    const room=(right-left+3)*(bottom-top+3);
    if(tiles.size>room){const old=[...tiles].sort((a,b)=>a[1].used-b[1].used);for(let i=0;i<old.length-room;i++)tiles.delete(old[i][0])}
  }
  function drawRipples(now){
    const water=scene.ripples;if(!water||displaySettings.lowEffects)return;
    const x=water.x*PX,y=water.y*PX,frame=water.frames[Math.floor(now/150)%water.frames.length];
    if(!visibleRect(x,y,frame.width*PX,frame.height*PX,0))return;
    // Copy only the part on screen; the river is longer than the window.
    const half=W/(2*CAMERA_ZOOM)+40,tall=H/(2*CAMERA_ZOOM)+40;
    const x0=Math.max(0,Math.floor((cameraX-half-x)/PX)),y0=Math.max(0,Math.floor((cameraY-tall-y)/PX));
    const x1=Math.min(frame.width,Math.ceil((cameraX+half-x)/PX)),y1=Math.min(frame.height,Math.ceil((cameraY+tall-y)/PX));
    if(x1<=x0||y1<=y0)return;
    ctx.imageSmoothingEnabled=false;ctx.globalAlpha=.55;
    ctx.drawImage(frame,x0,y0,x1-x0,y1-y0,x+x0*PX,y+y0*PX,(x1-x0)*PX,(y1-y0)*PX);
    ctx.globalAlpha=1;ctx.imageSmoothingEnabled=true;
  }
  const cellAt=(x,y)=>scene?.cells[Math.floor(y/100)]?.[Math.floor(x/100)]||'#';
  const solidAt=(x,y)=>'#TCBPR'.includes(cellAt(x,y));
  function addScorch(x,y,blast){
    if(displaySettings.lowEffects||!scene||!'.=,'.includes(cellAt(x,y)))return;
    let r=blast*.85;
    while(r>16&&[[1,0],[-1,0],[0,1],[0,-1]].some(([dx,dy])=>!'.=,'.includes(cellAt(x+dx*r,y+dy*r*.75))))r*=.8;
    scorches.push({x,y,r,life:14000,variant:scorches.length%4});if(scorches.length>40)scorches.shift();
  }
  function drawScorches(dt){
    for(const mark of scorches){
      mark.life-=dt*1000;if(!visibleRect(mark.x-mark.r,mark.y-mark.r,mark.r*2,mark.r*2))continue;
      ctx.globalAlpha=Math.min(.42,mark.life/9000);ctx.drawImage(Art.scorch(mark.variant),mark.x-mark.r,mark.y-mark.r*.75,mark.r*2,mark.r*1.5);
    }
    ctx.globalAlpha=1;scorches=scorches.filter(mark=>mark.life>0);
  }

  // --- things on the ground -----------------------------------------------------
  function drawGates(now){
    for(const [index,portal] of (mapDef().portals||[]).entries()){
      if(!visibleRect(portal.x-50,portal.y-40,100,80))continue;
      put(Art.gate(map),portal.x,portal.y+4);put(Art.vortex(map,Math.floor(now/80+index*3)%8),portal.x,portal.y);
    }
  }
  const SUPPLY={health:{label:'Health pack',color:'#ef7473'},armor:{label:'Armor',color:'#73c7e4'}};
  const supplyOf=kind=>SUPPLY[kind]||SUPPLY.armor;
  function drawPad(marker,color,seconds){
    if(!visibleRect(marker.x-36,marker.y-30,72,60))return;
    put(Art.pad(marker.available?color:'#5d6770'),marker.x,marker.y+10);
    if(marker.available)return;
    const done=1-Math.max(0,Math.min(1,(marker.respawn_in||0)/seconds));
    ctx.save();ctx.translate(marker.x,marker.y+6);ctx.scale(1,.55);ctx.strokeStyle=color;ctx.lineWidth=4;ctx.globalAlpha=.85;
    ctx.beginPath();ctx.arc(0,0,25,-Math.PI/2,-Math.PI/2+Math.PI*2*done);ctx.stroke();ctx.restore();
  }
  function drawSupplies(now){
    for(const marker of pickupSpawns)drawPad(marker,weapons[marker.weapon]?.color||'#d5bd68',PICKUP_RESPAWN_SECONDS);
    for(const marker of resourceSpawns)drawPad(marker,supplyOf(marker.kind).color,RESOURCE_RESPAWN_SECONDS);
    const float=(item,image,size)=>{
      if(!visibleRect(item.x-30,item.y-40,60,70))return;
      const lift=6+Math.sin(now/310+item.x)*3.5;
      ctx.globalAlpha=.32-lift*.012;ctx.fillStyle='#0c1213';ctx.beginPath();ctx.ellipse(item.x,item.y+8,15-lift*.4,5,0,0,Math.PI*2);ctx.fill();
      ctx.globalAlpha=1;put(image,snap(item.x),snap(item.y-6-lift),size);
    };
    for(const item of pickups)float(item,Art.weapon(item.weapon,weapons[item.weapon]?.color||item.color||'#d5bd68'),1);
    for(const item of resources)float(item,Art.item(item.kind),.9);
    for(const banner of Object.values(flags))if(visibleRect(banner.x-30,banner.y-60,60,80))put(Art.flag(banner.team===0?0:1,Math.floor(now/140)%4),banner.x+8,banner.y-22);
  }

  // --- your own walk ------------------------------------------------------------
  // Your pilot moves the moment a key goes down, by the server's own rules
  // (_move_player and _walk in backend/arena.py). The server still decides: each
  // snapshot is checked against the path you just walked, and anything that is
  // not on it is corrected at once and eased out on screen.
  const WALK={speed:192,tier:16,scale:.84,dash:660,dashMs:200,size:16,edge:34,inset:8};
  const walk={on:false,at:0,x:0,y:0,offX:0,offY:0,path:[],dashX:0,dashY:0,dashUntil:0,hopUntil:0};
  function blocked(x,y){
    const def=mapDef(),r=WALK.size,touches=([bx,by,w,h],inset)=>x+r>bx+inset&&x-r<bx+w-inset&&y+r>by+inset&&y-r<by+h-inset;
    if(x<WALK.edge||y<WALK.edge||x>WORLD_W-WALK.edge||y>WORLD_H-WALK.edge)return true;
    if(def.water?.some(pool=>touches(pool,0))&&!def.bridges?.some(([bx,by,w,h])=>x-r>=bx&&x+r<=bx+w&&y-r>=by&&y+r<=by+h))return true;
    return def.obstacles.some(block=>touches(block,WALK.inset));
  }
  function slide(dx,dy){
    for(let [sx,sy] of [[dx,0],[0,dy]]){
      if(!sx&&!sy)continue;
      if(!blocked(walk.x+sx,walk.y+sy)){walk.x+=sx;walk.y+=sy;continue}
      while(Math.abs(sx)+Math.abs(sy)>.3){sx/=2;sy/=2;if(!blocked(walk.x+sx,walk.y+sy)){walk.x+=sx;walk.y+=sy}}
    }
  }
  const startWalk=(p,now)=>Object.assign(walk,{on:true,at:now,x:p.x,y:p.y,offX:0,offY:0,path:[{x:p.x,y:p.y,at:now}],dashUntil:0,hopUntil:0});
  function advanceWalk(now=performance.now()){
    const p=localPlayer();
    if(!started||replayMode||spectatorMode||winner||!p||p.dead||!Number.isFinite(p.x)||!Number.isFinite(p.y)){walk.on=false;return}
    // First step, or back from a hidden tab: begin at the server's word.
    if(!walk.on||now-walk.at>350){startWalk(p,now);return}
    const dt=(now-walk.at)/1000;if(dt<=0)return;
    walk.at=now;
    const ease=Math.exp(-dt*(Math.hypot(walk.offX,walk.offY)>16?11:6));walk.offX*=ease;walk.offY*=ease;
    // No news for a while means the link is down: stand still, do not run off.
    if(now-stateAt<Math.max(450,stateIntervalMs*4+pingValue)){
      const dash=Math.max(0,Math.min(dt,dt-(now-walk.dashUntil)/1000)),go=moveIntent(),length=Math.hypot(go.x,go.y);
      if(dash)slide(walk.dashX*WALK.dash*dash,walk.dashY*WALK.dash*dash);
      if(length&&dash<dt){
        const speed=(WALK.speed+(p.upgrades?.velocity||0)*WALK.tier)*(weapons[p.weapon]?.movement_modifier||1)*WALK.scale*(p.is_zombie&&mode==='zombie_coop'?1.1:1);
        slide(go.x/length*speed*(dt-dash),go.y/length*speed*(dt-dash));
      }
    }
    walk.path.push({x:walk.x,y:walk.y,at:now});
    while(walk.path.length>2&&walk.path[1].at<now-1500)walk.path.shift();
  }
  function checkWalk(){
    const now=performance.now();advanceWalk(now);if(!walk.on)return;
    // The server's word is old by the trip there and back, plus however late it is.
    const p=localPlayer(),path=walk.path,oldest=now-Math.min(600,pingValue*1.5)-Math.max(stateIntervalMs,now-stateAt)-180;
    let near=path.at(-1),gap=Math.hypot(p.x-near.x,p.y-near.y);
    for(let i=path.length-1;i>0&&path[i].at>=oldest;i--){
      const a=path[i-1],b=path[i],dx=b.x-a.x,dy=b.y-a.y,long=dx*dx+dy*dy,t=long?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/long)):0;
      const x=a.x+dx*t,y=a.y+dy*t,d=Math.hypot(p.x-x,p.y-y);if(d<gap){gap=d;near={x,y}}
    }
    if(gap<2)return;
    // A gate or a respawn is a real jump. Everything else glides into place.
    if(gap>200){startWalk(p,now);return}
    const ex=p.x-near.x,ey=p.y-near.y;
    walk.x+=ex;walk.y+=ey;walk.offX-=ex;walk.offY-=ey;for(const spot of walk.path){spot.x+=ex;spot.y+=ey}
    if(blocked(walk.x,walk.y)){walk.offX+=walk.x-p.x;walk.offY+=walk.y-p.y;walk.x=p.x;walk.y=p.y;walk.path=[{x:p.x,y:p.y,at:now}]}
  }

  // --- pilots ---------------------------------------------------------------------
  function renderPoint(p,now=performance.now()){
    if(p.id===id&&walk.on)return{x:walk.x+walk.offX,y:walk.y+walk.offY};
    const old=previousPlayers.get(p.id);if(!old||!Number.isFinite(old.x)||!Number.isFinite(old.y)||!Number.isFinite(p.x)||!Number.isFinite(p.y))return{x:p.x,y:p.y};
    // A respawn or a gate puts the pilot somewhere else entirely, so that move
    // must never be drawn as a run across the map.
    if(old.dead&&!p.dead||Math.hypot(p.x-old.x,p.y-old.y)>200)return{x:p.x,y:p.y};
    // Take a little longer than one snapshot: a late one then finds everybody
    // still moving instead of frozen.
    const interval=Math.max(16,stateIntervalMs),t=Math.max(0,Math.min(1,(now-stateAt)/(interval+(replayMode?0:Math.min(interval,3+stateJitter*2)))));
    return{x:old.x+(p.x-old.x)*t,y:old.y+(p.y-old.y)*t};
  }
  const motionOf=playerId=>{let m=motion.get(playerId);if(!m){m={x:NaN,y:NaN,stride:0,speed:0,a:0,hitAt:-1e9,trail:null,trailAt:0};motion.set(playerId,m)}return m};
  function pose(p,dt,now){
    if(p.hidden&&p.id!==id)return null;
    const at=renderPoint(p,now);if(!Number.isFinite(at.x)||!Number.isFinite(at.y)||!visibleRect(at.x-60,at.y-80,120,140))return null;
    const m=motionOf(p.id),step=Number.isFinite(m.x)?Math.hypot(at.x-m.x,at.y-m.y):0,jumped=step>240;
    m.vx=jumped?0:at.x-m.x||0;m.vy=jumped?0:at.y-m.y||0;m.x=at.x;m.y=at.y;
    m.speed=jumped?0:soft(m.speed,step/Math.max(.004,dt),14,dt);
    m.stride=m.speed>24&&!p.dead?m.stride+(jumped?0:step/14):0;
    if(p.id===id&&!replayMode&&!p.dead){const aim=screenToWorld(mouse.x,mouse.y);m.a=Math.atan2(aim.y-at.y,aim.x-at.x)}
    else{const turn=Math.atan2(Math.sin((p.angle||0)-m.a),Math.cos((p.angle||0)-m.a));m.a+=turn*(1-Math.exp(-dt*18))}
    const c=Math.cos(m.a),s=Math.sin(m.a),side=Math.abs(c)>.5?'side':s>0?'down':'up';
    return{p,m,x:snap(at.x),y:snap(at.y),a:m.a,side,left:c<0,behind:s<-.35,lift:p.jumping||p.id===id&&walk.on&&now<walk.hopUntil?10:0,frame:m.stride?1+Math.floor(m.stride)%4:0,own:p.id===id,now};
  }
  function stamp(image,x,y,flip,feet=Art.PILOT.cy){
    ctx.save();ctx.translate(x,y);if(flip)ctx.scale(-1,1);
    ctx.drawImage(image,-Art.PILOT.cx*PX,-feet*PX,Art.PILOT.w*PX,Art.PILOT.h*PX);ctx.restore();
  }
  function drawShadow(o){
    if(o.p.dead)return;
    ctx.globalAlpha=.36;ctx.fillStyle='#0a1012';ctx.beginPath();ctx.ellipse(o.x+3,o.y+15,18-o.lift*.4,7,0,0,Math.PI*2);ctx.fill();
    // In team modes everyone wears their side's ring; otherwise only you do.
    const squad=mode==='team_dm'||mode==='ctf';
    if(o.own||squad){ctx.globalAlpha=o.own?.9:.55;ctx.strokeStyle=o.p.hue||'#e6c96f';ctx.lineWidth=2;ctx.beginPath();ctx.ellipse(o.x,o.y+14,21,9,0,0,Math.PI*2);ctx.stroke()}
    ctx.globalAlpha=1;
  }
  function drawWeapon(o){
    if(o.p.is_zombie)return;
    const key=o.p.weapon||'pulse',image=Art.weapon(key,weapons[key]?.color||'#e6c96f',true),kick=weaponRecoil.get(o.p.id)||0;
    ctx.save();ctx.translate(o.x,o.y-o.lift+3);ctx.rotate(o.a);if(o.left)ctx.scale(1,-1);
    ctx.translate(-4-kick,0);ctx.rotate(-kick*.014);
    ctx.drawImage(image,0,-10,image.artW*PX,image.artH*PX);ctx.restore();
  }
  function drawPilot(o){
    const {p,m,now}=o;
    if(p.dead){drawFallen(p,o.x,o.y,Math.max(0,Number(p.dead_for)||0),1);return}
    if(m.speed>330&&now-m.trailAt>34&&!displaySettings.lowEffects){m.trailAt=now;ghosts.push({image:Art.pilot(p.skin,p.hue,o.side,o.frame,{husk:!!p.is_zombie}),x:o.x,y:o.y-o.lift,flip:o.side==='side'&&o.left,life:190})}
    const image=Art.pilot(p.skin,p.hue,o.side,o.frame,{husk:!!p.is_zombie,flash:now-m.hitAt<75});
    if(p.id===id&&p.hidden)ctx.globalAlpha=.72;
    if(o.behind)drawWeapon(o);
    ctx.save();ctx.translate(o.x,o.y-o.lift);
    if(p.knocked)ctx.rotate(Math.sin(now/78+p.id.length*3)*.4);
    if(o.side==='side'&&o.left)ctx.scale(-1,1);
    ctx.drawImage(image,-Art.PILOT.cx*PX,-Art.PILOT.cy*PX,Art.PILOT.w*PX,Art.PILOT.h*PX);ctx.restore();
    if(!o.behind)drawWeapon(o);
    ctx.globalAlpha=1;
  }
  // A downed pilot holds the exact spot where they fell. ``dead_for`` is the
  // server-authoritative age of the death, so the topple plays once and lands
  // identically on every client.
  function drawFallen(p,x,y,age,alpha){
    const fall=1-Math.pow(1-Math.min(1,age/.42),3),tilt=Number(p.corpse_angle)||0,side=Math.cos(tilt)<0?-1:1;
    ctx.globalAlpha=.34*alpha;ctx.fillStyle='#2c1418';const pool=8+Math.min(1,age/2.2)*20;
    ctx.beginPath();ctx.ellipse(x+side*4,y+10,pool*fall,pool*.42*fall,0,0,Math.PI*2);ctx.fill();
    ctx.globalAlpha=alpha;ctx.save();ctx.translate(x-side*24*fall,y+16-4*fall);ctx.rotate(side*(Math.PI/2)*fall+Math.sin(tilt)*.3*fall);
    stamp(Art.pilot(p.skin,p.hue,'down',0,{dead:true,husk:!!p.is_zombie}),0,0,false,Art.PILOT.cy+8);
    ctx.restore();ctx.globalAlpha=1;
  }
  // Everything that stands up, back to front, so walls, crowns and pilots
  // cover each other by where they stand.
  function drawStanding(dt){
    ghosts=ghosts.filter(ghost=>(ghost.life-=dt*1000)>0);
    for(const ghost of ghosts){ctx.globalAlpha=ghost.life/190*.34;stamp(ghost.image,ghost.x,ghost.y,ghost.flip)}
    remains=remains.filter(body=>(body.life-=dt*1000)>0);
    for(const body of remains)if(visibleRect(body.x-50,body.y-50,100,100))drawFallen(body.p,body.x,body.y,9,Math.min(1,body.life/1500));
    ctx.globalAlpha=1;for(const o of poses)drawShadow(o);
    const order=poses.map(o=>({y:o.p.dead?o.y-30:o.y,pose:o}));
    for(const o of scene.overhead)if(visibleRect(o.x*PX,o.y*PX,o.c.width*PX,o.c.height*PX,24))order.push({y:o.base,top:o});
    order.sort((a,b)=>a.y-b.y);
    for(const {pose:o,top} of order){
      if(o){drawPilot(o);continue}
      let target=1;
      if(top.kind==='crown'){if(poses.some(q=>q.y<top.base&&Math.hypot(q.x-top.cx*PX,(q.y-14-top.cy*PX)*1.1)<top.r*PX))target=.34}
      else if(top.kind==='bush'){const [x,y,w,h]=top.rect;if(poses.some(q=>q.x>x-6&&q.x<x+w+6&&q.y>y-6&&q.y<y+h+6))target=.5}
      top.alpha=top.alpha===undefined?target:soft(top.alpha,target,11,dt);
      const k=view.s*PX;
      if(top.scale!==k&&spare>0){
        spare-=1;const x=top.x*k,y=top.y*k;top.px=Math.floor(x);top.py=Math.floor(y);top.hd=top.hd||document.createElement('canvas');
        top.hd.width=Math.ceil(x-top.px+top.c.width*k);top.hd.height=Math.ceil(y-top.py+top.c.height*k);
        resample(top.hd.getContext('2d'),top.c,0,0,top.c.width,top.c.height,k,x-top.px,y-top.py);top.scale=k;
      }
      deviceSpace();ctx.globalAlpha=top.alpha;
      if(top.scale===k)ctx.drawImage(top.hd,view.ox+top.px,view.oy+top.py);
      else{ctx.imageSmoothingEnabled=false;ctx.drawImage(top.c,view.ox+top.x*k,view.oy+top.y*k,top.c.width*k,top.c.height*k);ctx.imageSmoothingEnabled=true}
      ctx.globalAlpha=1;worldSpace();
    }
  }

  // --- light -----------------------------------------------------------------------
  const lit=()=>!displaySettings.lowEffects&&quality.level<3;
  function drawLight(now){
    if(!lit())return;
    const w=Math.ceil(W/6),h=Math.ceil(H/6);if(lightMap.width!==w||lightMap.height!==h){lightMap.width=w;lightMap.height=h}
    const g=lightCtx;g.setTransform(1,0,0,1,0,0);g.globalAlpha=1;g.globalCompositeOperation='source-over';g.fillStyle=mood().sky;g.fillRect(0,0,w,h);
    const kx=w/canvas.width,ky=h/canvas.height;g.setTransform(view.s*kx,0,0,view.s*ky,view.ox*kx,view.oy*ky);g.globalCompositeOperation='lighter';
    for(const o of poses)if(!o.p.dead)lamp(g,'#ffffff',o.x,o.y-10,o.own?330:150,o.own?.62:.3);
    for(const light of scene.lights)lamp(g,light.color,light.x,light.y+20,light.r,.8+Math.sin(now/190+light.seed)*light.pulse);
    for(const portal of mapDef().portals||[])lamp(g,Art.GATE[map]||Art.GATE.tidal,portal.x,portal.y,170,.7);
    for(const item of pickups)lamp(g,weapons[item.weapon]?.color||'#d5bd68',item.x,item.y,95,.5);
    for(const item of resources)lamp(g,supplyOf(item.kind).color,item.x,item.y,95,.5);
    for(const shot of liveShots())if(lookFor(shot).glow)lamp(g,projectileTint(shot),shot.x,shot.y,lookFor(shot).glow*3,.62);
    for(const flash of muzzles)lamp(g,flash.color||'#ffe9b0',flash.x,flash.y,170,flash.life/flash.max*.8);
    for(const ring of rings)if(ring.blast&&ring.layer==='main')lamp(g,'#ffb35c',ring.x,ring.y,ring.blast*4.4,(ring.life/ring.max)**1.3);
    // A near blast lights up the whole view. As a veil over the finished picture
    // the same flash would cost another full pass.
    g.setTransform(1,0,0,1,0,0);
    if(explosionFlash>0){g.globalAlpha=Math.min(.6,explosionFlash*.7);g.fillStyle='#ffd9a0';g.fillRect(0,0,w,h)}
    g.globalAlpha=1;
    if(!vignette){
      vignette=document.createElement('canvas');vignette.width=vignette.height=128;const v=vignette.getContext('2d'),fade=v.createRadialGradient(64,64,34,64,64,92);
      fade.addColorStop(0,'#ffffff');fade.addColorStop(1,'#6d7486');v.fillStyle=fade;v.fillRect(0,0,128,128);
    }
    g.globalCompositeOperation='multiply';g.drawImage(vignette,0,0,w,h);
    deviceSpace();ctx.globalAlpha=1;ctx.globalCompositeOperation='multiply';ctx.drawImage(lightMap,0,0,canvas.width,canvas.height);ctx.globalCompositeOperation='source-over';
  }
  function drawGlows(now){
    if(displaySettings.lowEffects)return;
    ctx.globalCompositeOperation='lighter';
    for(const light of scene.lights)lamp(ctx,light.color,light.x,light.y,light.flame?74:52,.42+Math.sin(now/140+light.seed)*light.pulse);
    for(const portal of mapDef().portals||[])lamp(ctx,Art.GATE[map]||Art.GATE.tidal,portal.x,portal.y,62,.34+Math.sin(now/260)*.08);
    for(const item of pickups)lamp(ctx,weapons[item.weapon]?.color||'#d5bd68',item.x,item.y-10,34,.26);
    for(const item of resources)lamp(ctx,supplyOf(item.kind).color,item.x,item.y-10,34,.26);
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
    for(const light of scene.lights)if(light.flame&&visibleRect(light.x-20,light.y-40,40,50))put(Art.flame(12,Math.floor(now/95+light.seed)%6),light.x,light.y-15);
    for(const o of poses)if(o.p.shielded&&!o.p.dead){
      const beat=1+Math.sin(now/130)*.03;ctx.globalCompositeOperation='lighter';lamp(ctx,'#6fd8ff',o.x,o.y-10,46*beat,.26);ctx.globalAlpha=.6;ctx.strokeStyle='#9be6ff';ctx.lineWidth=1.6;
      ctx.beginPath();ctx.ellipse(o.x,o.y-10,31*beat,36*beat,0,0,Math.PI*2);ctx.stroke();ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
    }
  }
  // A few drifting specks keep the air alive. They wrap around the view.
  function drawMotes(dt,now){
    if(displaySettings.lowEffects||quality.level>1)return;
    const kind=mood().mote,spanX=W/CAMERA_ZOOM+80,spanY=H/CAMERA_ZOOM+80;
    if(!motes.length)for(let i=0;i<34;i++)motes.push({x:Math.random()*spanX,y:Math.random()*spanY,t:Math.random()*9,v:.6+Math.random()*.8});
    const wrap=(value,span)=>((value%span)+span)%span,left=cameraX-spanX/2,top=cameraY-spanY/2;
    for(const mote of motes){
      mote.t+=dt;
      const sway=Math.sin(mote.t*1.3*mote.v)*16;
      if(kind==='leaf')mote.y+=26*mote.v*dt,mote.x-=14*mote.v*dt;else if(kind==='pollen')mote.x+=15*mote.v*dt,mote.y-=5*mote.v*dt;else mote.x+=Math.cos(mote.t*.7)*9*dt,mote.y+=Math.sin(mote.t*.9)*9*dt;
      const x=left+wrap(mote.x+sway-left,spanX),y=top+wrap(mote.y-top,spanY);
      if(kind==='firefly'){
        const shine=Math.max(0,Math.sin(mote.t*1.7));if(shine<.05)continue;
        ctx.globalCompositeOperation='lighter';lamp(ctx,'#c9f58a',x,y,11,shine*.55);ctx.globalAlpha=shine;ctx.fillStyle='#f3ffd2';ctx.fillRect(x-1,y-1,2,2);ctx.globalCompositeOperation='source-over';
      }else if(kind==='pollen'){ctx.globalAlpha=.5;ctx.fillStyle='#fff6cf';ctx.fillRect(x-1,y-1,2,2)}
      else{const turn=Math.sin(mote.t*3*mote.v);ctx.globalAlpha=.85;ctx.fillStyle=mote.v>1?'#e4833e':'#b8472c';ctx.fillRect(x-3,y-1,2+Math.abs(turn)*4,2);ctx.fillRect(x-1,y-2-turn,2,4)}
    }
    ctx.globalAlpha=1;
  }

  // --- shots ------------------------------------------------------------------------
  // Every weapon keeps its own silhouette, glow and spark. Colours come from
  // the server's tint, so body, trail, muzzle and blast always agree.
  const LOOK={
    pulse:{shape:'needle',glow:32,streak:38,hit:7,ring:9},rotary:{shape:'thorn',glow:18,streak:84,hit:5,ring:6},
    scatter:{shape:'shard',glow:15,streak:52,hit:4,ring:5},prism:{shape:'facet',glow:32,streak:30,spin:7,hit:6,ring:13},
    flare:{shape:'rocket',glow:42,smoke:1,hit:22,ring:14},rapid_flare:{shape:'rocket',size:.8,glow:36,smoke:1,hit:16,ring:11},
    seeker:{shape:'rocket',size:.9,glow:40,smoke:1,hit:20,ring:14},cursor:{shape:'orb',glow:50,smoke:1,hit:18,ring:13},
    bug:{shape:'mite',glow:16,hit:6,ring:6},flame:{fire:true,glow:40,hit:2,ring:0},
    healing_wave:{beam:true,glow:30,hit:0,ring:0},energy_sniper:{shape:'lance',glow:42,streak:240,hit:10,ring:12},
    lobber:{shape:'bomb'},rapid_lobber:{shape:'bomb',size:.86},energy_orb:{shape:'pulseorb',glow:52,streak:20,hit:9,ring:14}
  };
  const lookFor=shot=>LOOK[shot.kind==='energy_orb'?'energy_orb':shot.weapon]||LOOK[shot.kind]||LOOK.pulse;
  const projectileTint=shot=>shot.color||weapons[shot.weapon]?.color||'#cfe6ff';
  const COLOR_CACHE=new Map();
  function tone(hex,amount){
    const key=hex+'|'+amount,cached=COLOR_CACHE.get(key);if(cached)return cached;
    const n=parseInt(String(hex).replace('#',''),16);
    let r=(n>>16)&255,g=(n>>8)&255,b=n&255;if(!Number.isFinite(n)){r=255;g=255;b=255}
    const t=Math.min(1,Math.abs(amount)),target=amount>0?255:12;
    r=Math.round(r+(target-r)*t);g=Math.round(g+(target-g)*t);b=Math.round(b+(target-b)*t);
    const out='#'+((1<<24)+(r<<16)+(g<<8)+b).toString(16).slice(1);COLOR_CACHE.set(key,out);return out;
  }
  // Walk a shot forward until it meets a wall or a pilot. The state stream only
  // says "gone", so this is how sparks land on the wall and hits get credit.
  function traceShot(shot,seconds){
    const speed=Math.hypot(shot.vx||0,shot.vy||0);let x=shot.x,y=shot.y;
    if(speed<1||shot.kind==='arc')return{x,y,victim:null};
    const ux=shot.vx/speed,uy=shot.vy/speed,reach=speed*seconds;
    for(let d=0;d<=reach;d+=9){
      x=shot.x+ux*d;y=shot.y+uy*d;
      if(scene&&solidAt(x,y))return{x,y,victim:null};
      for(const p of players)if(p.id!==shot.owner&&!p.dead&&Math.abs(p.x-x)<26&&Math.abs(p.y-y)<26&&Math.hypot(p.x-x,p.y-y)<25)return{x,y,victim:p.id};
    }
    return{x,y,victim:null};
  }
  let shotFrame=-1,shotCache=[];
  function liveShots(){
    if(shotFrame===frameNo)return shotCache;
    const ahead=Math.min(stateIntervalMs/1000,Math.max(0,(frameAt-stateAt)/1000));shotFrame=frameNo;shotCache=[];
    for(const shot of [...projectiles,...debugProjectiles]){
      if(!Number.isFinite(shot.x)||!visibleRect(shot.x,shot.y,0,0,180))continue;
      const fast=Math.hypot(shot.vx||0,shot.vy||0)>700,at=fast?traceShot(shot,ahead):{x:shot.x+(shot.vx||0)*ahead,y:shot.y+(shot.vy||0)*ahead};
      const age=(shot.age||0)+ahead,trail=projectileTrails.get(shot.id),settle=trail?Math.max(0,1-age/.16):0;
      shotCache.push({...shot,x:at.x+(trail?.sx||0)*settle,y:at.y+(trail?.sy||0)*settle,age});
    }
    briefShots=briefShots.filter(shot=>shot.until>frameAt);
    for(const shot of briefShots)if(visibleRect(shot.x,shot.y,0,0,180))shotCache.push(shot);
    return shotCache;
  }
  const ARC_PEAK=46;
  const arcLift=u=>4*Math.max(0,Math.min(1,u))*(1-Math.max(0,Math.min(1,u)));
  function drawArc(shot,look){
    const u=shot.age/Math.max(.01,shot.total_life||1),reach=(shot.total_life||0)*Math.hypot(shot.vx||0,shot.vy||0),height=arcLift(u)*Math.max(12,Math.min(ARC_PEAK,reach*.2)),tint=projectileTint(shot);
    // The marked circle is the server's blast radius: stand outside, take nothing.
    if(shot.blast>0&&Number.isFinite(shot.target_x)&&u>.12){
      const near=Math.min(1,(u-.12)/.5);ctx.save();ctx.translate(shot.target_x,shot.target_y);
      ctx.globalAlpha=.1*near;ctx.fillStyle=tint;ctx.beginPath();ctx.arc(0,0,shot.blast,0,Math.PI*2);ctx.fill();
      ctx.globalAlpha=.6*near;ctx.strokeStyle=tint;ctx.lineWidth=2;ctx.setLineDash([9,7]);ctx.lineDashOffset=-shot.age*40;ctx.beginPath();ctx.arc(0,0,shot.blast,0,Math.PI*2);ctx.stroke();ctx.restore();
    }
    ctx.globalAlpha=.36;ctx.fillStyle='#0a0f10';ctx.beginPath();ctx.ellipse(shot.x,shot.y+4,10-height*.08,5-height*.03,0,0,Math.PI*2);ctx.fill();ctx.globalAlpha=1;
    ctx.save();ctx.translate(shot.x,shot.y-height);ctx.save();ctx.rotate(shot.age*9);put(Art.shot('bomb',tint),0,0,(look.size||1)*(1+height*.004));ctx.restore();
    if(!displaySettings.lowEffects){ctx.globalCompositeOperation='lighter';ctx.globalAlpha=.6+Math.sin(shot.age*50)*.3;ctx.drawImage(Art.glow('#ffb347'),-13,-24,26,26)}
    ctx.restore();ctx.globalAlpha=1;
  }
  function drawShots(dt){
    const list=liveShots(),glowing=!displaySettings.lowEffects;
    const owners=new Map(poses.map(o=>[o.p.id,o]));
    if(glowing)ctx.globalCompositeOperation='lighter';
    for(const shot of list){
      const look=lookFor(shot),tint=projectileTint(shot),a=Math.atan2(shot.vy||0,shot.vx||0),owner=owners.get(shot.owner);
      if(look.beam&&owner){
        const from={x:owner.x+Math.cos(a)*34,y:owner.y+Math.sin(a)*34+3},length=Math.hypot(shot.x-from.x,shot.y-from.y);
        ctx.save();ctx.translate(from.x,from.y);ctx.rotate(Math.atan2(shot.y-from.y,shot.x-from.x));
        ctx.globalAlpha=.8;ctx.drawImage(Art.glow(tint),48,0,1,96,0,-13,length,26);ctx.fillStyle='#eafff2';ctx.fillRect(0,-1.5,length,3);ctx.restore();ctx.globalAlpha=1;
      }
      if(!glowing)continue;
      if(look.streak){
        const run=owner?Math.min(look.streak,Math.max(0,Math.hypot(shot.x-owner.x,shot.y-owner.y)-34)):look.streak;
        if(run>4){ctx.save();ctx.translate(shot.x,shot.y);ctx.rotate(a);ctx.globalAlpha=.75;ctx.drawImage(Art.glow(tint),0,0,48,96,-run,-look.glow*.16,run+4,look.glow*.32);ctx.restore()}
      }
      if(look.glow)lamp(ctx,tint,shot.x,shot.y,look.glow,look.fire?.42:.6);
    }
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
    for(const shot of list){
      const look=lookFor(shot),tint=projectileTint(shot),owner=owners.get(shot.owner);
      if(look.beam)continue;
      if(shot.kind==='arc'){drawArc(shot,look);continue}
      if(owner&&Math.hypot(shot.x-owner.x,shot.y-owner.y)<26)continue;
      if(look.fire){
        const u=Math.min(1,shot.age/Math.max(.05,shot.total_life||.8));
        ctx.globalAlpha=1-u*u*.55;put(Art.blast(12,null,Math.min(8,Math.floor(u*9)),String(shot.id).length+(Number(shot.id)||0)&3),shot.x,shot.y,.55+u*.85);ctx.globalAlpha=1;continue;
      }
      ctx.save();ctx.translate(shot.x,shot.y);ctx.rotate(look.spin?shot.age*look.spin:Math.atan2(shot.vy||0,shot.vx||0));
      if(look.smoke&&look.shape==='rocket'){ctx.save();ctx.rotate(-Math.PI/2);put(Art.flame(8,Math.floor(shot.age*22)%6,shot.weapon==='cursor'?tint:undefined),0,-15*(look.size||1),(look.size||1)*.95);ctx.restore()}
      put(Art.shot(look.shape,tint),0,0,look.size||1);ctx.restore();
      if(look.smoke&&glowing&&Math.random()<dt*46)particles.push({x:shot.x-(shot.vx||0)*.04,y:shot.y-(shot.vy||0)*.04,vx:(Math.random()-.5)*14,vy:-10-Math.random()*10,life:420,max:420,r:3.4+Math.random()*2,grow:.09,smoke:true,tone:'smoke',frame:Math.floor(Math.random()*4),color:'#8a8880'});
    }
    ctx.globalAlpha=1;
  }

  // --- flashes, blasts, sparks ----------------------------------------------------------
  function drawMuzzles(dt){
    for(const flash of muzzles){
      flash.life-=dt*1000;const k=Math.max(0,flash.life/flash.max);if(displaySettings.lowEffects||!visibleRect(flash.x,flash.y,0,0,40))continue;
      const look=LOOK[flash.kind]||LOOK.pulse;if(look.fire||look.beam)continue;
      const tint=flash.color||'#ffe9b0',size=look.shape==='rocket'||look.shape==='bomb'?1.05:look.shape==='lance'?1:.72;
      ctx.save();ctx.translate(flash.x,flash.y);ctx.rotate(Math.atan2(flash.vy||0,flash.vx||1));
      const image=Art.flash(tint,Math.min(2,Math.floor((1-k)*3)));ctx.drawImage(image,-4,-image.artH*PX*size/2,image.artW*PX*size,image.artH*PX*size);
      ctx.globalCompositeOperation='lighter';ctx.globalAlpha=k*.7;ctx.drawImage(Art.glow(tint),-34,-34,68,68);ctx.restore();
    }
    ctx.globalAlpha=1;muzzles=muzzles.filter(flash=>flash.life>0);
  }
  // Fire weapons burn orange; the odd ones out burn in their own colour.
  const blastTint=kind=>kind==='cursor'||kind==='bug'?weapons[kind]?.color:null;
  function drawBlasts(dt){
    for(const ring of rings){
      ring.life-=dt*1000;const t=1-Math.max(0,ring.life/ring.max),reach=ring.blast||ring.r||10;
      if(!visibleRect(ring.x-reach,ring.y-reach,reach*2,reach*2,60))continue;
      const calm=displaySettings.lowEffects;
      if(!ring.blast){
        if(calm)continue;
        ctx.globalCompositeOperation='lighter';lamp(ctx,ring.color,ring.x,ring.y,ring.r*2.6*(.6+t*.6),(1-t)*.8);
        ctx.globalAlpha=(1-t)*.8;ctx.strokeStyle=ring.color;ctx.lineWidth=2.5*(1-t);ctx.beginPath();ctx.arc(ring.x,ring.y,ring.r*(.5+t*1.2),0,Math.PI*2);ctx.stroke();
      }else if(ring.layer==='outer'){
        ctx.globalCompositeOperation='lighter';ctx.globalAlpha=(1-t)**2*.75;ctx.strokeStyle=ring.color;ctx.lineWidth=1+(1-t)*9;
        ctx.beginPath();ctx.arc(ring.x,ring.y,ring.blast*(.35+.95*(1-(1-t)**3)),0,Math.PI*2);ctx.stroke();
      }else if(ring.layer==='core'){
        if(calm)continue;
        ctx.globalCompositeOperation='lighter';lamp(ctx,'#fff1c4',ring.x,ring.y,ring.blast*4.2,(1-t)**2*.9);
      }else{
        // Sizes snap to a few steps so the painted frames are shared.
        const radius=Math.max(12,Math.round(ring.blast/PX/4)*4+2),frame=Math.min(Art.FRAMES-1,Math.floor(t*Art.FRAMES));
        put(Art.blast(radius,blastTint(ring.kind),frame,(ring.seed||0)%3),ring.x,ring.y);
      }
      ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
    }
    rings=rings.filter(ring=>ring.life>0);
  }
  function drawParticles(dt){
    for(const p of particles){
      p.x+=p.vx*dt;p.y+=p.vy*dt;p.life-=dt*1000;if(p.life<=0)continue;
      if(p.grow)p.r=Math.min(26,p.r+p.grow*dt*60);else{const drag=Math.exp(-dt*4.5);p.vx*=drag;p.vy*=drag}
      if(!visibleRect(p.x,p.y,0,0,30))continue;
      const fade=p.life/p.max;
      if(p.smoke){ctx.globalAlpha=Math.min(.55,fade*.7)*Math.min(1,Math.max(0,(p.max-p.life-(p.wait||0))/(p.wait||50)));put(Art.puff(p.tone||'smoke',p.frame||0),p.x,p.y,p.r/8)}
      else{const size=(p.r>1?3:2)*(fade<.35?.6:1);ctx.globalAlpha=Math.min(1,fade*1.8);ctx.fillStyle=p.color;ctx.fillRect(p.x-size/2,p.y-size/2,size,size)}
    }
    ctx.globalAlpha=1;particles=particles.filter(p=>p.life>0);
  }

  // --- names, health and numbers -----------------------------------------------------------
  const FONT='"Segoe UI",system-ui,"Microsoft YaHei",sans-serif';
  function label(text,x,y,{color='#f4efd9',size=11,weight=700,align='center',edge='rgba(9,14,18,.88)'}={}){
    ctx.font=weight+' '+size+'px '+FONT;ctx.textAlign=align;ctx.textBaseline='alphabetic';ctx.lineJoin='round';ctx.lineWidth=3.2;ctx.strokeStyle=edge;ctx.strokeText(text,x,y);ctx.fillStyle=color;ctx.fillText(text,x,y);
  }
  function drawPlates(dt){
    const me=localPlayer(),squad=mode==='team_dm'||mode==='ctf';
    for(const o of poses){
      const {p,m,own}=o;
      if(p.dead){m.trail=null;continue}
      const max=Math.max(1,p.max_hp||100),hp=Math.max(0,Math.min(1,p.hp/max)),armor=Math.max(0,Math.min(1,(p.armor||0)/(p.max_armor||100)));
      // A pale strip lags behind the real value, so a hit is easy to size up.
      if(m.trail===null||m.trail<hp)m.trail=hp;else if(o.now-m.hitAt>260)m.trail=soft(m.trail,hp,7,dt);
      const w=own?54:46,x=snap(o.x-w/2),y=snap(o.y-o.lift-(p.is_zombie?64:60)),friend=own||squad&&me&&p.team===me.team;
      ctx.fillStyle='rgba(9,13,17,.86)';ctx.fillRect(x-2,y-2,w+4,armor>0?13:9);
      ctx.fillStyle='#2b3138';ctx.fillRect(x,y,w,5);
      ctx.fillStyle='#fff0c9';ctx.fillRect(x,y,w*m.trail,5);
      const fill=hp<.28?'#f0523f':friend?'#74d868':'#ec7f4e';
      ctx.fillStyle=fill;ctx.fillRect(x,y,w*hp,5);ctx.fillStyle='rgba(255,255,255,.34)';ctx.fillRect(x,y,w*hp,1.6);
      // One notch per 25 health: you can count how many hits are left.
      ctx.fillStyle='rgba(9,13,17,.72)';for(let part=25;part<max;part+=25)ctx.fillRect(x+w*part/max-.5,y,1,5);
      if(armor>0){ctx.fillStyle='#1c2c38';ctx.fillRect(x,y+6.5,w,3);ctx.fillStyle='#6fd0f2';ctx.fillRect(x,y+6.5,w*armor,3)}
      if(!own)label((p.name||''),o.x,y-5,{color:squad?tone(p.hue,.35):p.is_zombie?'#f3c98f':'#f4efd9',size:11});
    }
  }
  function drawSupplyLabels(){
    const me=localPlayer();if(!me||!Number.isFinite(me.x))return;
    const near=item=>Math.hypot(me.x-item.x,me.y-item.y)<96;
    for(const marker of pickupSpawns)if(near(marker)){const w=weapons[marker.weapon],name=w?.name||marker.weapon;label(marker.available?name+(w?.slot?'  ['+String(w.slot).toUpperCase()+']':''):name+'  '+Math.ceil(marker.respawn_in||0)+'s',marker.x,marker.y+44,{color:marker.available?tone(w?.color||'#ffffff',.45):'#b9beb6',size:11.5})}
    for(const marker of resourceSpawns)if(near(marker)){const kind=supplyOf(marker.kind);label(kind.label+(marker.available?'':'  '+Math.ceil(marker.respawn_in||0)+'s'),marker.x,marker.y+44,{color:marker.available?tone(kind.color,.45):'#b9beb6',size:11.5})}
  }
  function drawDamageNumbers(dt){
    for(const item of damageNumbers){
      item.life-=dt*1000;const t=1-item.life/item.max;if(!visibleRect(item.x-24,item.y-104,48,60,40))continue;
      const pop=t<.12?.6+t/.12*.75:Math.max(1,1.35-(t-.12)*2.4);
      ctx.globalAlpha=Math.max(0,Math.min(1,item.life/item.max*2.4));
      label(String(item.value),item.x+item.dx*t,item.y-74-30*(1-(1-t)**2),{color:item.color,size:item.size*pop,weight:900});
    }
    ctx.globalAlpha=1;damageNumbers=damageNumbers.filter(item=>item.life>0);
  }
  let redEdge=null;
  function drawScreenFeedback(){
    screenSpace();const me=localPlayer();
    if(explosionFlash>0&&!lit()){ctx.fillStyle='rgba(255,196,120,'+Math.min(.2,explosionFlash*.24)+')';ctx.fillRect(0,0,W,H)}
    const low=me&&!me.dead&&!spectatorMode&&me.hp<(me.max_hp||100)*.3?.34+Math.sin(performance.now()/210)*.12:0,hurt=Math.max(low,damageFlash);
    if(hurt>0){
      if(!redEdge){redEdge=document.createElement('canvas');redEdge.width=redEdge.height=128;const g=redEdge.getContext('2d'),fade=g.createRadialGradient(64,64,38,64,64,90);fade.addColorStop(0,'rgba(214,38,32,0)');fade.addColorStop(1,'rgba(214,38,32,.9)');g.fillStyle=fade;g.fillRect(0,0,128,128)}
      ctx.globalAlpha=Math.min(.85,hurt);ctx.drawImage(redEdge,0,0,W,H);ctx.globalAlpha=1;
    }
    const mark=Math.max(hitConfirm,killConfirm);
    if(mark>0){
      const kill=killConfirm>0,near=5+(1-mark)*3,far=near+(kill?11:8);
      ctx.save();ctx.translate(mouse.x,mouse.y);ctx.globalAlpha=Math.min(1,mark*1.8);ctx.lineCap='round';
      for(const [color,width] of [['rgba(10,14,18,.8)',kill?6:5],[kill?'#ff5b45':'#fff7df',kill?3:2.2]]){ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();for(const [dx,dy] of [[1,1],[1,-1],[-1,1],[-1,-1]]){ctx.moveTo(dx*near,dy*near);ctx.lineTo(dx*far,dy*far)}ctx.stroke()}
      ctx.restore();
    }
  }

  // --- minimap ----------------------------------------------------------------------------
  function ensureMinimapStatic(){
    if(miniMap.width!==300){miniMap.width=300;miniMap.height=200}
    if(minimapStaticCanvas&&minimapStaticKey===scene)return minimapStaticCanvas;
    const c=document.createElement('canvas');c.width=300;c.height=200;const g=c.getContext('2d');minimapStaticKey=scene;minimapStaticCanvas=c;
    const pal=Scene.PALETTE[map]||Scene.PALETTE.tidal,css=value=>'rgb('+(value&255)+','+(value>>>8&255)+','+(value>>>16&255)+')';
    const paint={'.':pal.ground[1],',':pal.reed[3],'~':pal.water[3],'=':pal.wood[4],T:pal.leaf[4],C:pal.wood[3],B:pal.wood[3],P:pal.stone[5],R:pal.stone[3],'#':pal.stone[4]};
    for(let row=0;row<20;row++)for(let col=0;col<30;col++){
      const kind=scene?scene.cells[row][col]:'.';g.fillStyle=css(paint['.']);g.fillRect(col*10,row*10,10,10);if(kind==='.')continue;
      g.fillStyle=css(paint[kind]);if('CBPRT'.includes(kind)){g.beginPath();g.arc(col*10+5,row*10+5,4.2,0,Math.PI*2);g.fill()}else g.fillRect(col*10,row*10,10,10);
      if(kind==='#'&&scene.cells[row+1]&&scene.cells[row+1][col]!=='#'){g.fillStyle=css(pal.stone[2]);g.fillRect(col*10,row*10+7,10,3)}
    }
    for(const portal of mapDef().portals||[]){g.fillStyle='#0d1418';g.beginPath();g.arc(portal.x/10,portal.y/10,6.5,0,Math.PI*2);g.fill();g.fillStyle=Art.GATE[map]||Art.GATE.tidal;g.beginPath();g.arc(portal.x/10,portal.y/10,4.4,0,Math.PI*2);g.fill()}
    return c;
  }
  // A pilot is drawn on the minimap only when you could actually see them.
  // Grass-concealed enemies arrive from the server with x/y = null, and
  // anyone outside the camera view is invisible on the map regardless of
  // distance. Reveal rules -- sharing a grass patch, firing, or being fired
  // upon -- clear the concealment server-side, but the enemy still has to be
  // inside the view box to appear.
  function minimapShouldShow(player){
    if(player.id===id)return true;
    if(!Number.isFinite(player.x)||!Number.isFinite(player.y))return false;
    return visibleRect(player.x,player.y,0,0,0);
  }
  let minimapAt=0;
  function drawMinimap(){
    if(!displaySettings.minimap||!started)return;
    // At a tenth of the size everything moves a tenth as fast: 25 times a second do.
    if(spare<Infinity&&frameAt>=minimapAt&&frameAt-minimapAt<38)return;minimapAt=frameAt;
    const base=ensureMinimapStatic(),k=.1,dot=(x,y,r,color)=>{miniCtx.fillStyle='#0d1418';miniCtx.beginPath();miniCtx.arc(x*k,y*k,r+1.6,0,Math.PI*2);miniCtx.fill();miniCtx.fillStyle=color;miniCtx.beginPath();miniCtx.arc(x*k,y*k,r,0,Math.PI*2);miniCtx.fill()};
    miniCtx.globalAlpha=1;miniCtx.drawImage(base,0,0);
    for(const marker of pickupSpawns){miniCtx.globalAlpha=marker.available?1:.3;miniCtx.fillStyle=weapons[marker.weapon]?.color||'#f0dc83';miniCtx.fillRect(marker.x*k-2,marker.y*k-2,4,4)}
    for(const marker of resourceSpawns){miniCtx.globalAlpha=marker.available?1:.3;miniCtx.fillStyle=supplyOf(marker.kind).color;miniCtx.fillRect(marker.x*k-3,marker.y*k-1,6,2);miniCtx.fillRect(marker.x*k-1,marker.y*k-3,2,6)}
    miniCtx.globalAlpha=1;
    const w=W/CAMERA_ZOOM*k,h=H/CAMERA_ZOOM*k,x=cameraX*k-w/2,y=cameraY*k-h/2;
    miniCtx.fillStyle='rgba(255,246,196,.1)';miniCtx.fillRect(x,y,w,h);miniCtx.strokeStyle='rgba(255,240,190,.75)';miniCtx.lineWidth=1.5;miniCtx.strokeRect(x,y,w,h);
    for(const banner of Object.values(flags))dot(banner.x,banner.y,4,banner.team===0?'#55caff':'#ff8b69');
    for(const player of players)if(player.id!==id&&!player.dead&&minimapShouldShow(player))dot(player.x,player.y,3.6,player.is_zombie?'#d8706a':player.hue||'#f0e9bd');
    const me=localPlayer();
    if(me&&Number.isFinite(me.x)){
      const a=motion.get(id)?.a||0;miniCtx.save();miniCtx.translate(me.x*k,me.y*k);miniCtx.rotate(a);
      miniCtx.beginPath();miniCtx.moveTo(8,0);miniCtx.lineTo(-5,5.5);miniCtx.lineTo(-2.5,0);miniCtx.lineTo(-5,-5.5);miniCtx.closePath();miniCtx.fillStyle='#fff3a6';miniCtx.strokeStyle='#0d1418';miniCtx.lineWidth=2;miniCtx.stroke();miniCtx.fill();miniCtx.restore();
    }
  }

  // --- lobby pictures -------------------------------------------------------------------------
  function paintPreviews(){
    for(const slot of document.querySelectorAll('canvas[data-map-preview]')){
      const mapId=slot.dataset.mapPreview||slot.closest('[data-map]')?.dataset.map,def=maps[mapId],baked=def&&sceneCache.get(sceneKeyOf(mapId,def));
      if(!baked||slot.dataset.ready===mapId)continue;
      const g=slot.getContext('2d'),k=slot.width/1500;g.imageSmoothingEnabled=true;g.imageSmoothingQuality='high';
      g.drawImage(baked.ground,0,0,slot.width,slot.height);for(const o of baked.overhead)g.drawImage(o.c,o.x*k,o.y*k,o.c.width*k,o.c.height*k);
      slot.dataset.ready=mapId;
    }
  }
  function paintSkin(){
    const slot=document.querySelector('#skin-canvas');if(!slot)return;
    const g=slot.getContext('2d'),image=Art.pilot(selectedSkin,'#e6c96f','down',0);g.clearRect(0,0,slot.width,slot.height);g.imageSmoothingEnabled=false;g.drawImage(image,0,0,slot.width,slot.height);
  }
  function drawWeaponIcon(icon,key){
    const g=icon.getContext('2d'),image=Art.weapon(key,weapons[key]?.color||'#d7d99a'),k=Math.min(icon.width/image.artW,icon.height/image.artH);
    g.imageSmoothingEnabled=true;g.drawImage(image,(icon.width-image.artW*k)/2,(icon.height-image.artH*k)/2,image.artW*k,image.artH*k);
  }
  // Blast frames are painted on first use. Paint them between frames instead,
  // so the first rocket of a match does not cost a hitch.
  function warmSprites(){
    const jobs=[];
    for(const [key,w] of Object.entries(weapons))if(w.blast)for(let variant=0;variant<3;variant++)for(let frame=0;frame<Art.FRAMES;frame++)jobs.push(()=>Art.blast(Math.max(12,Math.round(w.blast/PX/4)*4+2),blastTint(key),frame,variant));
    for(let variant=0;variant<4;variant++)for(let frame=0;frame<9;frame++)jobs.push(()=>Art.blast(12,null,frame,variant));
    const next=()=>{const until=performance.now()+3;while(jobs.length&&performance.now()<until)jobs.pop()();if(jobs.length&&started)setTimeout(next,24)};setTimeout(next,600);
  }

  // --- one frame ----------------------------------------------------------------------------------
  function draw(dt=1/60,now=performance.now(),still=false){
    // One clock per frame: the walk, the glides and the shots all use it.
    const drawStarted=performance.now();frameNo+=1;frameAt=now;spare=still?Infinity:3;
    advanceWalk(now);updateCamera(dt);updateWeaponRecoil(dt);updateDamageFeedback(dt);
    cameraShake=Math.max(0,cameraShake-dt*26);
    // Two out-of-step waves shake the view: strong, but the eye can follow it.
    const power=cameraShake*.3+screenShake*.26,shakeX=(Math.sin(now*.061)+Math.sin(now*.097+1.3))*.5*power,shakeY=(Math.sin(now*.071+2.1)+Math.sin(now*.103))*.5*power;
    view.s=canvas.width/W*CAMERA_ZOOM;
    view.ox=Math.round(canvas.width/2-(cameraX-shakeX-cameraKickX)*view.s);view.oy=Math.round(canvas.height/2-(cameraY-shakeY-cameraKickY)*view.s);
    deviceSpace();ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.imageSmoothingEnabled=true;
    if(!ensureScene()){ctx.fillStyle='#0e1516';ctx.fillRect(0,0,canvas.width,canvas.height);return}
    for(const shot of debugProjectiles){shot.age+=dt;shot.x+=shot.vx*dt;shot.y+=shot.vy*dt}
    debugProjectiles=debugProjectiles.filter(shot=>shot.age<shot.total_life);
    if(motion.size>players.length+12)for(const key of motion.keys())if(!players.some(p=>p.id===key))motion.delete(key);
    poses=players.map(p=>pose(p,dt,now)).filter(Boolean);
    drawGround();worldSpace();drawRipples(now);drawScorches(dt);drawGates(now);drawSupplies(now);drawStanding(dt);
    drawLight(now);worldSpace();
    drawGlows(now);drawMuzzles(dt);drawShots(dt);drawBlasts(dt);drawParticles(dt);drawMotes(dt,now);
    drawPlates(dt);drawSupplyLabels();drawDamageNumbers(dt);
    drawScreenFeedback();drawMinimap();
    drawFrameMs=performance.now()-drawStarted;drawCostMs=drawCostMs*.9+drawFrameMs*.1;
  }
  // If this machine cannot keep up, give up resolution first and light last.
  // On a fast screen the first, mild step comes as soon as a quarter of its pace
  // is missing; anything more waits until play itself suffers. Every change is a
  // trial: a step down stays only if it really helped, and a calm stretch earns a
  // step back up. One busy moment must not leave the picture coarse all evening.
  function setQuality(level){quality.level=level;quality.slow=quality.good=0;fitCanvas()}
  function governQuality(now){
    if(document.hidden||!started||replayMode){quality.slow=quality.good=0;quality.trial=null;return}
    const trial=quality.trial,pace=1000/refresh/Math.max(1,Math.ceil(1000/MAX_RENDER_FPS/refresh-.5));
    if(trial){
      // The first half second still carries the cost of the change itself.
      if(trial.n++<1)return;
      trial.sum+=fpsValue;if(trial.n<5)return;
      const fps=trial.sum/4,worked=trial.step>0?fps>trial.before*1.12:fps>=(quality.level?52:Math.max(52,pace*.8));quality.trial=null;
      // Ask less and less often, so a failed try is not seen every minute.
      if(!worked){setQuality(quality.level-trial.step);quality.rest=Math.min(600000,quality.rest*2);quality.restUntil=now+quality.rest}
      return;
    }
    quality.mean+=(fpsValue-quality.mean)*.3;if(now<quality.restUntil)return;
    quality.slow=Math.max(0,quality.slow+(fpsValue<(quality.level?46:Math.max(46,pace*.75))?1:-1));
    quality.good=fpsValue>=(quality.level>1?57:Math.max(57,pace*.93))?quality.good+1:0;
    const step=quality.slow>=4&&quality.level<3?1:quality.good>=16&&quality.level>0?-1:0;
    if(step){quality.trial={step,before:quality.mean,sum:0,n:0};setQuality(quality.level+step)}
  }
  // Behind the lobby the camera drifts over the selected map.
  function idleLoop(now){
    if(started||replayMode){idleId=null;return}
    if(now-idleAt>=32){draw(Math.min(.05,(now-idleAt)/1000),now);idleAt=now}
    idleId=requestAnimationFrame(idleLoop);
  }
  const stillPlease=window.matchMedia?.('(prefers-reduced-motion: reduce)');
  function startIdle(){
    if(started||replayMode)return;
    if(stillPlease?.matches){draw(undefined,undefined,true);return}
    if(idleId===null)idleId=requestAnimationFrame(idleLoop);
  }
  function loop(now){
    if(!started){animationFrameId=null;return}
    // Book the next frame first: one bad frame must never freeze the match.
    animationFrameId=requestAnimationFrame(loop);
    if(!onBeat(now))return;
    const dt=Math.min(.04,Math.max(0,(now-last)/1000));last=now;
    updatePerf(now);if(now-lastHudAt>=HUD_INTERVAL_MS){syncHud();updateScoreboard();lastHudAt=now}draw(dt,now);
    if(testReconnectMode){renderSamples.push({at:now,draw_ms:drawFrameMs});if(renderSamples.length>1000)renderSamples.shift()}
  }
  // Draw on every n-th refresh of the screen, as close to the target rate as
  // that allows: 120 on a 240 Hz panel, 144 on 144 Hz, 60 on 60 Hz. A cap that
  // ignores the screen's rhythm gives uneven frames, and scrolling judders. After
  // a late frame the very next refresh counts, so a slow moment never gets slower.
  let beats=[],beatAt=0,refresh=1000/60,drawnAt=0;
  function onBeat(now){
    if(beatAt)beats.push(now-beatAt);beatAt=now;
    // Remember the screen's best pace: under load the refreshes come late, too.
    if(beats.length>=60){beats.sort((a,b)=>a-b);refresh=Math.min(beats[12],refresh*1.02);beats=[]}
    if(now-drawnAt<1000/MAX_RENDER_FPS-refresh/2)return false;
    drawnAt=now;return true;
  }
  async function refreshRooms(){
    try{
      const response=await fetch('/api/arena/rooms',{cache:'no-store'});if(!response.ok)throw Error();
      const active=await response.json(),list=document.querySelector('#room-list');list.replaceChildren();
      if(!active.length){const empty=document.createElement('span');empty.className='empty-rooms';empty.textContent='No open rooms right now';list.append(empty);if(!joinError&&!ui.startButton.disabled)ui.status.textContent='Leave the room code empty to create a new arena, or open an invite link from a friend.';return}
      for(const item of active){
        const button=document.createElement('button');button.type='button';button.className='room-card';
        const code=document.createElement('b');code.textContent=item.code;const name=document.createElement('small');name.textContent=item.map_name;
        const count=document.createElement('small');count.textContent=item.mode_name+' · '+item.players+'/'+item.capacity;
        button.append(code,name,count);button.onclick=()=>{
          ui.room.value=item.code;selectMode(item.mode);
          selectedMap=item.map;map=item.map;document.querySelectorAll('[data-map]').forEach(card=>card.classList.toggle('active',card.dataset.map===item.map));
          ui.status.textContent='Selected '+item.code;startIdle();
        };list.append(button);
      }if(!joinError)ui.status.textContent='Enter the same room code to join your friend in the arena';
    }catch{if(!joinError)ui.status.textContent='Room list is unavailable right now; use an invite link from a friend'}
  }
  async function loadMapPreviews(){
    try{
      const response=await fetch('/api/arena/maps',{cache:'no-store'});if(!response.ok)throw Error();
      const definitions=await response.json();maps=Object.fromEntries(definitions.map(({id,...definition})=>[id,definition]));for(const mapId of [selectedMap,...Object.keys(maps)])bakeAhead(mapId);startIdle();
    }catch{}
  }
  function selectMode(value){
    selectedMode=value;
    document.querySelectorAll('[data-mode]').forEach(button=>{
      const active=button.dataset.mode===value;
      button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
    });
  }
  function cycleSkin(){
    const index=PILOT_SKINS.findIndex(skin=>skin.id===selectedSkin);
    const skin=PILOT_SKINS[(index+1)%PILOT_SKINS.length];
    selectedSkin=skin.id;ui.skinCycle.dataset.skin=skin.id;ui.skinName.textContent=skin.name;
    ui.skinCycle.setAttribute('aria-label','Switch pilot skin, current: '+skin.name);paintSkin();
  }
  const params=new URLSearchParams(location.search);if(params.has('room')){ui.room.value=params.get('room').slice(0,8).toUpperCase();ui.inviteNote.textContent='Joining friend room '+ui.room.value;ui.inviteNote.classList.remove('hidden')}
  document.querySelectorAll('[data-ability]').forEach(button=>button.addEventListener('click',()=>{
    useAbility(button.dataset.ability);
  }));
  document.querySelectorAll('[data-mode]').forEach(button=>button.addEventListener('click',()=>{
    selectMode(button.dataset.mode);winner=null;
  }));
  ui.skinCycle.addEventListener('click',cycleSkin);
  ui.lobbyChatForm.addEventListener('submit',event=>{
    event.preventDefault();const content=ui.lobbyChatInput.value.trim();
    if(content&&lobbySocket?.readyState===WebSocket.OPEN){
      lobbySocket.send(JSON.stringify({type:'chat',name:ui.name.value,content}));
      ui.lobbyChatInput.value='';ui.lobbyChatInput.focus();
    }else if(content)toast('Lobby channel is not connected yet');
  });
  document.querySelectorAll('[data-upgrade]').forEach(button=>button.addEventListener('click',()=>{
    selectUpgrade(button.dataset.upgrade);
    if(started&&(localPlayer()?.stat_points??localPlayer()?.skill_points??0)>0)toast('Upgrade selected, press Space to confirm');
  }));
  ui.confirmUpgrade.addEventListener('click',()=>buyUpgrade(selectedUpgrade));
  selectUpgrade(selectedUpgrade);
  document.querySelectorAll('[data-map]').forEach(button=>button.addEventListener('click',()=>{selectedMap=button.dataset.map;map=selectedMap;document.querySelectorAll('[data-map]').forEach(item=>item.classList.toggle('active',item===button));startIdle()}));
  const leaveRoom=()=>{intentionalSocketClose=true;clearTimeout(reconnectTimer);send({type:'leave'});socket?.close();location.href='/arena/'};
  ui.startButton.addEventListener('click',()=>{spectatorMode=false;if(!guideSeen)openGuide(true);else join()});ui.watchRoom?.addEventListener('click',()=>{if(!ui.room.value.trim()){ui.status.textContent='Enter a room code before spectating';return}spectatorMode=true;join()});ui.restart.addEventListener('click',leaveRoom);
  ui.createRoom.addEventListener('click',()=>{ui.room.value='';joinError='';ui.createRoom.classList.add('hidden');ui.inviteNote.classList.add('hidden');const url=new URL(location.href);url.searchParams.delete('room');history.replaceState(null,'',url);ui.status.textContent='Room code is empty — enter the arena to create a new room.';ui.startButton.focus()});
  ui.matchResultReplay?.addEventListener('click',downloadReplay);
  ui.matchResultAgain?.addEventListener('click',()=>{if(started&&winner)send({type:'vote_map',map:selectedMap});else{intentionalSocketClose=true;clearTimeout(reconnectTimer);socket?.close();location.href='/arena/'}});
  ui.matchResultLobby?.addEventListener('click',leaveRoom);
  ui.replayToggle?.addEventListener('click',toggleReplayPause);
  ui.replaySeek?.addEventListener('input',event=>seekReplay(event.target.value));
  ui.replayExit?.addEventListener('click',stopReplay);
  ui.settings?.addEventListener('click',()=>{ui.optionsPanel?.classList.toggle('hidden');applyDisplaySettings()});
  ui.replayFile?.addEventListener('change',event=>loadReplayFile(event.target.files?.[0]));
  for(const key of Object.keys(displaySettings)){
    document.querySelector('#option-'+key.replace(/[A-Z]/g,match=>'-'+match.toLowerCase()))?.addEventListener('change',event=>setDisplaySetting(key,event.target.type==='range'?event.target.value:event.target.checked));
  }
  document.querySelector('#refresh-rooms').addEventListener('click',refreshRooms);
  ui.copyRoom.addEventListener('click',async()=>{const invite=new URL(location.href);invite.searchParams.set('room',room||'');try{await navigator.clipboard.writeText(invite.href);toast('Room invite link copied')}catch{toast('Room code: '+room)}});
  document.querySelector('#chat').addEventListener('submit',event=>{event.preventDefault();const input=document.querySelector('#chat-input'),content=input.value.trim();if(content)send({type:'chat',content});input.value='';document.querySelector('#chat').classList.add('hidden');canvas.focus()});
  function pointerMove(event){
    const rect=canvas.getBoundingClientRect(),point={x:(event.clientX-rect.left)*W/rect.width,y:(event.clientY-rect.top)*H/rect.height};
    if(event.pointerType==='touch'&&event.pointerId===touch.moveId){const dx=event.clientX-touch.originX,dy=event.clientY-touch.originY,len=Math.hypot(dx,dy),max=58,s=len>max?max/len:1;touch.moveX=dx*s/max;touch.moveY=dy*s/max}
    else{mouse.x=point.x;mouse.y=point.y}
  }
  function pullTrigger(){
    // Tell the server right away. It keeps even the shortest click for one shot.
    mouse.down=true;sendInput();
    const p=localPlayer(),ammo=p?.ammo?.[p.weapon];
    if(started&&!spectatorMode&&p&&!p.dead&&ammo?.mag===0)sfx('empty',{own:true});
  }
  canvas.addEventListener('pointerdown',event=>{
    if(guideIsOpen())return;
    canvas.focus();const rect=canvas.getBoundingClientRect(),x=(event.clientX-rect.left)*W/rect.width,y=(event.clientY-rect.top)*H/rect.height;
    if(event.pointerType==='touch'){event.preventDefault();if(x<W*.43&&touch.moveId===null){touch.moveId=event.pointerId;touch.originX=event.clientX;touch.originY=event.clientY;touch.moveX=touch.moveY=0}else{touch.aimId=event.pointerId;mouse.x=x;mouse.y=y;pullTrigger()}canvas.setPointerCapture(event.pointerId)}
    else if(event.button===0){mouse.x=x;mouse.y=y;pullTrigger()}
    else if(event.button===2){mouse.x=x;mouse.y=y;useAbility('dash')}
  });
  canvas.addEventListener('pointermove',pointerMove);
  function releasePointer(event){if(event.pointerId===touch.moveId){touch.moveId=null;touch.moveX=touch.moveY=0}if(event.pointerType==='touch'&&event.pointerId===touch.aimId){touch.aimId=null;mouse.down=false}}
  canvas.addEventListener('pointerup',releasePointer);canvas.addEventListener('pointercancel',releasePointer);canvas.addEventListener('contextmenu',e=>e.preventDefault());
  canvas.addEventListener('wheel',event=>{
    if(!started)return;
    event.preventDefault();const owned=ownedWeapons(),current=owned.indexOf(localPlayer()?.weapon||'pulse');
    const next=(current+(event.deltaY>0?1:-1)+owned.length)%owned.length;chooseWeapon(owned[next]);
  },{passive:false});
  window.addEventListener('mouseup',()=>mouse.down=false);
  window.addEventListener('blur',()=>{
    keys.clear();mouse.down=false;touch.moveId=touch.aimId=null;touch.moveX=touch.moveY=0;
    if(started)sendInput();
  });
  window.addEventListener('keydown',event=>{
    if(guideIsOpen())return;
    if(event.target instanceof HTMLInputElement)return;const key=event.key.toLowerCase();
    if(['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright',' ','tab','y'].includes(key)||key in KEY_WEAPONS)event.preventDefault();
    if(key==='enter'&&started&&document.activeElement!==document.querySelector('#chat-input')){event.preventDefault();document.querySelector('#chat').classList.remove('hidden');mouse.down=false;document.querySelector('#chat-input').focus();return}
    if(key==='tab'&&started){document.querySelector('#scoreboard').classList.remove('hidden');return}
    if((key==='['||key===']')&&started&&(spectatorMode||localPlayer()?.dead)){event.preventDefault();cycleSpectator(key===']'?1:-1);return}
    if(event.repeat)return;steer(()=>keys.add(key));
    if(key in KEY_WEAPONS)chooseWeapon(KEY_WEAPONS[key]);
    if(key===' '&&started)buyUpgrade(selectedUpgrade);
    if(key==='q')useAbility('shield');if(key==='e')useAbility('repair');
    if('vxc'.includes(key))buyUpgrade({v:'vitality',x:'velocity',c:'amplify'}[key]);
    if(key==='b')buyUpgrade('regeneration');
    if(key==='g')buyUpgrade('tenacity');
    if(key==='t')buyUpgrade('rapid');
    if(key==='f')buyUpgrade('swift');
    if(key==='p')buyUpgrade('penetration');
    if(key==='r')send({type:'reload'});
  });
  window.addEventListener('keyup',event=>{const key=event.key.toLowerCase();steer(()=>keys.delete(key));if(key==='tab')document.querySelector('#scoreboard').classList.add('hidden')});
  // A phone sends no click for a second finger, and the first one is busy walking.
  // So a second finger presses a HUD button the moment it lands on it.
  document.addEventListener('pointerdown',event=>{
    if(event.pointerType==='touch'&&!event.isPrimary)event.target.closest?.('.hud button:not(:disabled)')?.click();
  });
  // Buttons answer with a click. The first press also wakes the sound up,
  // because a browser stays silent until the player has touched the page.
  document.addEventListener('pointerdown',event=>{if(event.target.closest?.('button,select,summary')){ensureAudio();sfx('ui_click',{own:true})}});
  document.addEventListener('pointerover',event=>{
    const button=event.pointerType==='mouse'&&event.target.closest?.('button:not(:disabled)');
    if(button&&!button.contains(event.relatedTarget))sfx('ui_hover',{own:true});
  });
  loadDisplaySettings();connectLobbyChat();loadMapPreviews();refreshRooms();roomTimer=setInterval(()=>{if(!started&&!ui.start.classList.contains('hidden'))refreshRooms()},4500);
  canvas.style.imageRendering='auto';fitCanvas();paintSkin();startIdle();
  // So that nobody waits for the sound device on the way into a match.
  window.MorrowAudio?.prepare?.();
  new ResizeObserver(()=>{if(fitCanvas()&&!started)draw(0,undefined,true)}).observe(canvas.parentElement);
})();
