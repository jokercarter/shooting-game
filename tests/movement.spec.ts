import {test,expect,Page} from '@playwright/test';

// These tests replace the game server with a scripted one, so what the browser
// does on its own and what it does on the server's word can be told apart.
type Pilot={x:number;y:number};
type Heard={at:number;type:string;x?:number;y?:number;fire?:boolean;ability?:string};
type Shown={frame:number;frameAt:number;shown:Pilot;server:Pilot;on:boolean;off:number};
type Hooks=typeof window&{__morrowTestWalk:()=>Shown;__morrowTestBlocked:(x:number,y:number)=>boolean;__log:(Pilot&{at:number})[]};

const WEAPONS={pulse:{name:'Pulse Needle',kind:'bolt',color:'#6ff2cf',damage:28,speed:450,life:1.4,cooldown:.2,clip:9999,reload:1}};
const SPEED=192*.84;

async function enter(page:Page,obey:boolean){
  const maps=Object.fromEntries((await (await page.request.get('/api/arena/maps')).json()).map((item:{id:string})=>[item.id,item]));
  const pilot:Pilot={x:2300,y:1180},heard:Heard[]=[],go={x:0,y:0,dash:0,dx:0,dy:0};
  await page.addInitScript(()=>localStorage.setItem('morrow-fields-guide-v1','done'));
  await page.routeWebSocket(/\/arena\/ws(\?|$)/,socket=>{
    let timer:NodeJS.Timeout|undefined,moved=Date.now();
    // With ``obey`` the stand-in walks the pilot exactly as the real server does.
    const walk=()=>{
      const now=Date.now(),dt=(now-moved)/1000;moved=now;if(!obey)return;
      const dash=Math.max(0,Math.min(dt,dt-(now-go.dash)/1000)),length=Math.hypot(go.x,go.y)||1;
      pilot.x+=go.dx*660*dash+go.x/length*SPEED*(dt-dash);pilot.y+=go.dy*660*dash+go.y/length*SPEED*(dt-dash);
    };
    const state=()=>({type:'state',room:'WALK01',map:'tidal',mode:'normal',mode_name:'Normal Deathmatch',round_number:1,round_elapsed:5,round_remaining:475,capacity:20,state_interval_ms:50,
      team_scores:{0:0,1:0},flags:{},winner:null,map_votes:{},map_vote_in:null,projectiles:[],feed:[],pickup_spawns:[],pickups:[],resource_spawns:[],resources:[],
      players:[{id:'me',name:'Rifter',x:pilot.x,y:pilot.y,angle:0,hue:'#6fe0cf',skin:'wayfinder',hp:100,max_hp:100,armor:0,max_armor:100,energy:100,weapon:'pulse',owned_weapons:['pulse'],upgrades:{},
        ammo:{pulse:{mag:9999,reserve:-1,reload_remaining:0}},score:0,kills:0,deaths:0,level:1,xp:0,xp_start:0,xp_to_next:60,stat_points:0,dead:false,dead_for:0,hidden:false,is_bot:false,team:0}]});
    socket.onMessage(raw=>{
      const message=JSON.parse(String(raw));heard.push({at:Date.now(),...message});
      if(message.type==='join'&&!timer){socket.send(JSON.stringify({...state(),type:'welcome',id:'me',maps,weapons:WEAPONS}));timer=setInterval(()=>{walk();try{socket.send(JSON.stringify(state()))}catch{clearInterval(timer)}},50)}
      if(message.type==='input'){walk();go.x=message.x;go.y=message.y}
      if(message.type==='ability'&&message.ability==='dash'){walk();const length=Math.hypot(go.x,go.y)||1;go.dx=go.x/length;go.dy=go.y/length;go.dash=Date.now()+200}
      if(message.type==='ping')socket.send(JSON.stringify({type:'pong',sent:message.sent}));
    });
  });
  await page.goto('/arena/?test-reconnect');
  await page.getByRole('button',{name:'Enter the arena'}).click();
  await page.waitForFunction(()=>(window as Hooks).__morrowTestWalk?.()?.on);
  // Start in a lane with room to run and dash to the right.
  Object.assign(pilot,await page.evaluate(()=>{
    const {__morrowTestBlocked:blocked}=window as Hooks;
    for(let y=200;y<1800;y+=40)for(let x=200;x<2400;x+=40){let free=true;for(let step=-60;step<=440&&free;step+=8)free=!blocked(x+step,y);if(free)return{x,y}}
    throw new Error('no open lane');
  }));
  await expect.poll(()=>page.evaluate(()=>(window as Hooks).__morrowTestWalk().shown.x)).toBeCloseTo(pilot.x,0);
  await page.evaluate(()=>{
    const view=window as Hooks;view.__log=[];let seen=-1;
    const note=()=>{const now=view.__morrowTestWalk();if(now.frame!==seen){seen=now.frame;view.__log.push({...now.shown,at:now.frameAt})}requestAnimationFrame(note)};requestAnimationFrame(note);
  });
  return{pilot,heard};
}
const shown=(page:Page)=>page.evaluate(()=>(window as Hooks).__morrowTestWalk().shown);
const log=(page:Page)=>page.evaluate(()=>(window as Hooks).__log);

test('the pilot answers a key before the server does, and still obeys it',async({page})=>{
  const {pilot}=await enter(page,false);
  await page.keyboard.down('d');
  await expect.poll(async()=>(await shown(page)).x-pilot.x,{intervals:[20],timeout:1500}).toBeGreaterThan(6);
  // This server never lets the pilot move. The browser may run ahead by the
  // length of a slow connection, but not the 400 px these 2.5 s are worth.
  await page.waitForTimeout(2500);
  expect(Math.max(...(await log(page)).map(at=>at.x))-pilot.x).toBeLessThan(200);
  await page.keyboard.up('d');
  await expect.poll(async()=>Math.abs((await shown(page)).x-pilot.x),{timeout:3000}).toBeLessThan(2.5);
});

test('running, stopping and dashing agree with the server without a jerk',async({page})=>{
  const {pilot}=await enter(page,true),start=pilot.x,box=(await page.locator('#arena').boundingBox())!;
  await page.keyboard.down('d');await page.waitForTimeout(350);
  await page.mouse.click(box.x+box.width*.8,box.y+box.height/2,{button:'right'});
  await page.waitForTimeout(350);await page.keyboard.up('d');await page.waitForTimeout(600);
  // How fast the pilot is ever drawn going backwards, in px a second: 2 px a frame
  // at 60 frames. A busy machine draws fewer, longer frames, which is not a jerk.
  const steps=await log(page),back=steps.slice(1).map((now,i)=>(steps[i].x-now.x)*1000/Math.max(1000/60,now.at-steps[i].at));
  expect(pilot.x-start).toBeGreaterThan(200);
  expect(Math.max(...back)).toBeLessThan(120);
  expect(Math.abs((await shown(page)).x-pilot.x)).toBeLessThan(3);
});

test('a gate puts the pilot on the other side at once',async({page})=>{
  const {pilot}=await enter(page,false),from=pilot.x;
  pilot.x=from+(from>1500?-900:900);
  await expect.poll(async()=>(await shown(page)).x).toBeCloseTo(pilot.x,0);
  // No frame may show the pilot anywhere between the two gates.
  expect((await log(page)).filter(at=>Math.abs(at.x-from)>5&&Math.abs(at.x-pilot.x)>5)).toEqual([]);
});

test('a quick click is reported the moment it happens',async({page})=>{
  const {heard}=await enter(page,false),box=(await page.locator('#arena').boundingBox())!;
  await page.mouse.move(box.x+box.width*.7,box.y+box.height/2);
  const before=heard.length;
  await page.evaluate(()=>{
    const canvas=document.querySelector('#arena')!,at={clientX:900,clientY:480,button:0,pointerId:1,pointerType:'mouse',bubbles:true};
    canvas.dispatchEvent(new PointerEvent('pointerdown',at));window.dispatchEvent(new MouseEvent('mouseup',{button:0}));
  });
  await page.waitForTimeout(400);
  // Pressed and released within one timer step: both must still reach the server.
  const fire=heard.slice(before).filter(item=>item.type==='input').map(item=>item.fire),first=fire.indexOf(true);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(fire.lastIndexOf(true)).toBe(first);
  expect(fire.at(-1)).toBe(false);
});
