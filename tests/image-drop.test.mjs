import test from 'node:test';
import assert from 'node:assert/strict';
import {createImageDropController} from '../.test-output/image-drop.mjs';
const file=(name='capture.png',type='image/png')=>new File(['image bytes'],name,{type});
const transfer=f=>({types:['Files'],files:[f],items:[]});
function setup(){
  let active=true,marker,selected;
  const calls=[],errors=[],highlights=[],read=[];
  const cm={coordsChar(p,mode){calls.push({point:p,mode});return{line:0,ch:4}},setSelection(a,b){selected=[a,b]},focus(){calls.push('focus')},setBookmark(p,options){marker={p:{...p},options,cleared:false};return{find:()=>marker.cleared?undefined:marker.p,clear:()=>{marker.cleared=true}}}};
  const enqueued=[];
  const c=createImageDropController({getEditor:()=>active?cm:null,enqueue:(files,editor,range)=>{enqueued.push({files,editor,range});return true},beginRead(){read.push('start');let done=false;return()=>{if(!done){done=true;read.push('end')}}},onHighlight:a=>highlights.push(a),onError:e=>errors.push(e)});
  const e=data=>({dataTransfer:data,clientX:321,clientY:456,prevented:false,stopped:false,preventDefault(){this.prevented=true},stopPropagation(){this.stopped=true}});
  return{c,cm,calls,errors,highlights,read,enqueued,e,get marker(){return marker},get selected(){return selected},stop(){active=false}};
}
test('dragover accepts protected Files payload and shows drop target',()=>{const h=setup(),e=h.e({types:['Files'],files:[],items:[]});assert.equal(h.c.dragOver(e),true);assert.equal(e.prevented,true);assert.equal(e.stopped,true);assert.deepEqual(h.highlights,[true]);h.c.leave();assert.deepEqual(h.highlights,[true,false])});
test('ordinary text drags and stopped editor are untouched',async()=>{const h=setup(),e=h.e({types:['text/plain'],files:[],items:[]});assert.equal(h.c.dragOver(e),false);await h.c.drop(e);assert.equal(e.prevented,false);h.stop();const f=h.e(transfer(file()));assert.equal(h.c.dragOver(f),false);await h.c.drop(f);assert.equal(f.prevented,false)});
test('immediate file drop uses viewport coordinates, not previous selection',async()=>{const h=setup(),e=h.e(transfer(file()));await h.c.drop(e);assert.equal(e.prevented,true);assert.equal(e.stopped,true);assert.deepEqual(h.calls[0],{point:{left:321,top:456},mode:'window'});assert.deepEqual(h.selected,[{line:0,ch:4},{line:0,ch:4}]);assert.deepEqual(h.enqueued[0].range,{from:{line:0,ch:4},to:{line:0,ch:4}});assert.equal(h.enqueued[0].files[0].type,'image/png');assert.equal(h.marker.cleared,true);assert.deepEqual(h.read,['start','end'])});
test('empty-MIME screenshot drop is normalized to PNG',async()=>{const h=setup();await h.c.drop(h.e(transfer(file('Screenshot 2026-11-10 at 16.30.22.png',''))));assert.equal(h.enqueued[0].files[0].type,'image/png');assert.equal(await h.enqueued[0].files[0].text(),'image bytes')});
test('native promised file handle is requested in drop tick and tracked while it resolves',async()=>{const h=setup();let resolve,started=false;const promise=new Promise(r=>resolve=r);const data={types:['Files'],files:[],items:[{kind:'file',type:'',getAsFile:()=>null,getAsFileSystemHandle(){started=true;return promise}}]};const task=h.c.drop(h.e(data));assert.equal(started,true);assert.deepEqual(h.read,['start']);h.marker.p={line:0,ch:9};resolve({kind:'file',getFile:async()=>file('promised.png','')});await task;assert.deepEqual(h.enqueued[0].range,{from:{line:0,ch:9},to:{line:0,ch:9}});assert.deepEqual(h.read,['start','end']);assert.equal(h.marker.cleared,true)});
test('editor switch before promised file completion cancels insertion and releases state',async()=>{const h=setup();let resolve;const data={types:['Files'],items:[{kind:'file',getAsFile:()=>null,getAsFileSystemHandle:()=>new Promise(r=>resolve=r)}]};const task=h.c.drop(h.e(data));h.stop();resolve({kind:'file',getFile:async()=>file()});await task;assert.equal(h.enqueued.length,0);assert.equal(h.errors.length,1);assert.deepEqual(h.read,['start','end']);assert.equal(h.marker.cleared,true)});
test('nonimage files never reach uploader or normal CodeMirror binary drop',async()=>{const h=setup(),e=h.e(transfer(file('private.pdf','application/pdf')));await h.c.drop(e);assert.equal(e.prevented,true);assert.equal(h.enqueued.length,0);assert.equal(h.errors.length,1);assert.deepEqual(h.read,['start','end']);assert.equal(h.marker.cleared,true)});
test('invalid drop coordinates fail without upload or leaked pending state',async()=>{const h=setup();h.cm.coordsChar=()=>({line:-1,ch:0});await h.c.drop(h.e(transfer(file())));assert.equal(h.enqueued.length,0);assert.equal(h.errors.length,1);assert.deepEqual(h.read,[])});


test('partial FileList collects immediate and promised images once and tracks the drop point', async () => {
  const h = setup();
  const ready = file('ready.png');
  let resolve, captured = false;
  const pending = new Promise(done => { resolve = done; });
  const data = { types: ['Files'], files: [ready], items: [
    { kind: 'file', getAsFileSystemHandle: async () => ({kind: 'file', getFile: async () => ready}) },
    { kind: 'file', getAsFileSystemHandle() { captured = true; return pending; } },
  ] };
  const result = h.c.drop(h.e(data));
  assert.equal(captured, true, 'capture native handles before the drop event returns');
  assert.deepEqual(h.read, ['start']);
  assert.equal(h.enqueued.length, 0);
  h.marker.p = {line: 0, ch: 9};
  resolve({kind: 'file', getFile: async () => file('promised.png')});
  await result;
  assert.deepEqual(h.enqueued[0].files.map(f => f.name), ['ready.png', 'promised.png']);
  assert.deepEqual(h.enqueued[0].range, {from: {line: 0, ch: 9}, to: {line: 0, ch: 9}});
  assert.deepEqual(h.read, ['start', 'end']);
  assert.equal(h.marker.cleared, true);
  assert.deepEqual(h.errors, []);
});

test('mixed synchronous and promised items are collected without a FileList', async () => {
  const h = setup();
  const ready = file('ready.png');
  const promised = file('promised.png');
  await h.c.drop(h.e({types: ['Files'], files: [], items: [
    {kind: 'file', getAsFile: () => ready},
    {kind: 'file', getAsFile: () => null, getAsFileSystemHandle: async () => ({kind: 'file', getFile: async () => promised})},
  ]}));
  assert.deepEqual(h.enqueued[0].files, [ready, promised]);
  assert.deepEqual(h.read, ['start', 'end']);
});

test('an immediate image does not skip extensionless image identification', async () => {
  const h = setup();
  const screenshot = new File([Uint8Array.from([137,80,78,71,13,10,26,10])], 'Screenshot');
  await h.c.drop(h.e({types: ['Files'], files: [file('ready.png'), screenshot], items: []}));
  assert.deepEqual(h.enqueued[0].files.map(f => [f.name, f.type]), [
    ['ready.png', 'image/png'], ['Screenshot', 'image/png'],
  ]);
});

test('stopping the editor while reading a mixed drop cancels the whole insertion', async () => {
  const h = setup();
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const result = h.c.drop(h.e({types: ['Files'], files: [], items: [
    {kind: 'file', getAsFile: () => file('ready.png')},
    {kind: 'file', getAsFileSystemHandle: () => pending},
  ]}));
  h.stop();
  resolve({kind: 'file', getFile: async () => file('promised.png')});
  await result;
  assert.equal(h.enqueued.length, 0);
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.read, ['start', 'end']);
  assert.equal(h.marker.cleared, true);
});

test('mixed zero-byte item drop uploads each resolved image once at the tracked position', async () => {
  const h = setup();
  const ready = file('ready.png'), promised = file('promised.png');
  const empty = new File([], 'promised.png', { type: 'image/png' });
  let resolve, captured = false;
  const pending = new Promise(done => { resolve = done; });
  const items = [
    { kind: 'file', getAsFile: () => ready },
    { kind: 'file', getAsFile: () => empty,
      getAsFileSystemHandle() { captured = true; return pending; },
      webkitGetAsEntry: () => ({ isFile: true, file: ok => ok(promised) }),
    },
  ];
  const result = h.c.drop(h.e({ types: ['Files'], files: [], items }));
  const capturedInEvent = captured;
  const enqueuedInEvent = h.enqueued.length;
  items.length = 0;
  h.marker.p = { line: 0, ch: 12 };
  resolve({ kind: 'file', getFile: async () => promised });
  await result;
  assert.equal(capturedInEvent, true);
  assert.equal(enqueuedInEvent, 0);
  assert.equal(h.enqueued.length, 1);
  assert.deepEqual(h.enqueued[0].files, [ready, promised]);
  assert.deepEqual(h.enqueued[0].range, { from: { line: 0, ch: 12 }, to: { line: 0, ch: 12 } });
  assert.deepEqual(h.read, ['start', 'end']);
  assert.equal(h.marker.cleared, true);
  assert.deepEqual(h.errors, []);
});

test('stopping while a zero-byte item resolves cancels insertion and clears its bookmark', async () => {
  const h = setup();
  const empty = new File([], 'promised.png', { type: 'image/png' });
  let resolve, captured = false;
  const pending = new Promise(done => { resolve = done; });
  const result = h.c.drop(h.e({ items: [
    { kind: 'file', getAsFile: () => file('ready.png') },
    { kind: 'file', getAsFile: () => empty,
      getAsFileSystemHandle() { captured = true; return pending; },
    },
  ] }));
  h.stop();
  resolve({ kind: 'file', getFile: async () => file('promised.png') });
  await result;
  assert.equal(captured, true);
  assert.equal(h.enqueued.length, 0);
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.read, ['start', 'end']);
  assert.equal(h.marker.cleared, true);
});
