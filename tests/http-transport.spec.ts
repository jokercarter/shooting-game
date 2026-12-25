import {test,expect,Browser,Page} from '@playwright/test';

// Networks that block WebSockets get the same game over plain HTTP. These pages
// take that road against the real server.
const HTTP='?transport=http';
async function open(browser:Browser,query=HTTP){
  const page=await browser.newPage();
  await page.addInitScript(()=>localStorage.setItem('morrow-fields-guide-v1','done'));
  await page.goto('/arena/'+query);
  return page;
}
async function enter(page:Page,room=''){
  if(room)await page.getByLabel('Room code').fill(room);
  await page.getByRole('button',{name:'Enter the arena'}).click();
  await expect(page.locator('body')).toHaveClass(/in-match/);
  return new URL(page.url()).searchParams.get('room')!;
}
/** Every message the page uploads, and the connection it uses for each stream. */
function listen(page:Page){
  const said:any[]=[],streams:string[]=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname.endsWith('/transport/send'))said.push(...request.postDataJSON().messages);
    if(url.pathname.endsWith('/transport/stream'))streams.push(url.searchParams.get('sid')!);
  });
  return {said,streams};
}

test('a click that ends before the next upload still fires over HTTP',async({browser})=>{
  const page=await open(browser);
  await page.getByRole('button',{name:/More options/}).click();
  await page.locator('[data-mode="duel"]').click();
  const room=await enter(page);
  // A spectator on a normal connection counts what the server lets the pilot fire.
  await page.evaluate(room=>new Promise<void>((ready,refused)=>{
    const shots=(window as any).shots=new Set(),socket=new WebSocket(`ws://${location.host}/arena/ws`);
    socket.onopen=()=>socket.send(JSON.stringify({type:'join',room,spectator:true}));
    socket.onmessage=event=>{
      const news=JSON.parse(event.data);
      for(const shot of [...news.projectiles||[],...news.spent||[]])shots.add(shot.id);
      if(news.type==='welcome')ready();else if(news.type==='error')refused(new Error(news.message));
    };
  }),room);
  for(let click=1;click<=5;click+=1){
    await page.evaluate(()=>{
      document.querySelector('#arena')!.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:900,clientY:300,pointerId:1,pointerType:'mouse'}));
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    await expect.poll(()=>page.evaluate(()=>(window as any).shots.size),{message:'shots after click '+click}).toBe(click);
    await page.waitForTimeout(900); // the starting gun needs .85 s between two shots
  }
  await page.close();
});

test('leaving over HTTP frees the place at once, by the button and by leaving the page',async({browser})=>{
  const stays=await open(browser,''),leaves=await open(browser),pilots=stays.locator('#pilot-count');
  const room=await enter(stays);
  await enter(leaves,room);
  await expect(pilots).toHaveText('2 / 20');
  await leaves.locator('#restart').click();
  await expect(pilots).toHaveText('1 / 20');

  await leaves.goto('/arena/'+HTTP);
  await enter(leaves,room);
  await expect(pilots).toHaveText('2 / 20');
  await leaves.goto('about:blank');
  await expect(pilots).toHaveText('1 / 20');
  await leaves.close();
  await stays.close();
});

test('a pilot whose HTTP connection drops comes back as the same pilot',async({browser})=>{
  const page=await open(browser,HTTP+'&test-reconnect');
  const pilot=()=>page.evaluate(()=>(window as any).__morrowTestLocalPlayer()?.id);
  await enter(page);
  const before=await pilot();
  await page.evaluate(()=>(window as any).__morrowTestDisconnect());
  await expect(page.getByText('RECONNECTING',{exact:true})).toBeVisible();
  await expect(page.getByText('LIVE FRONTIER',{exact:true})).toBeVisible();
  expect(await pilot()).toBe(before);
  await expect(page.locator('#pilot-count')).toHaveText('1 / 20');
  await page.close();
});

test('the lobby chat comes back when the server has ended its HTTP connection',async({page,request})=>{
  const {streams}=listen(page);
  await page.goto('/arena/'+HTTP);
  await expect.poll(()=>streams.length).toBe(1);
  // What a page finds that was asleep for longer than the server waits.
  await request.post('/api/arena/transport/send',{data:{sid:streams[0],messages:[],close:true}});
  await expect.poll(()=>new Set(streams).size,{timeout:10000}).toBe(2);
  await page.locator('#lobby-chat-input').fill('back again');
  await page.locator('#lobby-chat-input').press('Enter');
  await expect(page.locator('#lobby-chat-list')).toContainText('back again');
});

test('a quiet lobby tells the server that it is still open',async({page})=>{
  const {said,streams}=listen(page);
  await page.clock.install();
  await page.goto('/arena/'+HTTP);
  await expect.poll(()=>streams.length).toBe(1);
  expect(said).toEqual([]);
  await page.clock.fastForward(31000);
  await expect.poll(()=>said).toEqual([{type:'ping'}]);
});

test('a pilot who is refused over HTTP reads why',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('morrow-fields-guide-v1','done'));
  await page.goto('/arena/'+HTTP+'&room=NOROOM');
  await page.getByRole('button',{name:'Enter the arena'}).click();
  await expect(page.locator('#lobby-status')).toContainText('This room has closed');
});
