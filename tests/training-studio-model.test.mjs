import test from 'node:test';
import assert from 'node:assert/strict';
import {boards,cellBox,cellBlend,dependencies,heat,heatLegendStops,hitCell,phaseStep,playback,revealFor} from '../app/play/rocket/train/studio-model.ts';

test('phase stepping traverses every stage and reaches the final updated weights',()=>{
  assert.equal(phaseStep(0,-1,50),0);
  assert.equal(phaseStep(0,1,50),4);
  assert.equal(phaseStep(4,1,50),8);
  assert.equal(phaseStep(8,1,50),12);
  assert.equal(phaseStep(7.5,1,50),8);
  assert.equal(phaseStep(7.5,-1,50),0);
  assert.equal(phaseStep(596,1,50),600);
  assert.equal(phaseStep(600,1,50),600);
  assert.equal(phaseStep(600,-1,50),596);
  let time=0;
  for(let step=0;step<150;step++) time=phaseStep(time,1,50);
  assert.equal(time,600);
  const end=playback(time,50);
  assert.equal(cellBlend({layer:0,row:127,col:6},revealFor(0,end.phase,end.part)),1);
});

test('all 17,408 cell centres round-trip through touch geometry',()=>{
  let count=0;
  for(let layer=0;layer<3;layer++)for(let row=0;row<boards[layer].rows;row++)for(let col=0;col<boards[layer].cols;col++){
    const cell={layer,row,col},box=cellBox(cell);
    assert.deepEqual(hitCell(layer,box.x+box.width/2,box.y+box.height/2),cell);count++;
  }
  assert.equal(count,17408);
});
test('exact downstream dependencies use column j of next weight matrix',()=>{
  assert.deepEqual(dependencies({layer:1,row:91,col:77}),[{layer:2,row:0,col:91}]);
  const deps=dependencies({layer:0,row:83,col:6});assert.equal(deps.length,128);
  deps.forEach((c,k)=>assert.deepEqual(c,{layer:1,row:k,col:83}));
  assert.deepEqual(dependencies({layer:2,row:0,col:90}),[]);
});
test('update sweep reveals single weights in column-major order and exact endpoints',()=>{
  const a={layer:1,row:63,col:63},index=63*128+63;
  assert.equal(cellBlend(a,index/16384),0);
  assert.equal(cellBlend(a,(index+.5)/16384),.5);
  assert.equal(cellBlend(a,(index+1)/16384),1);
  for(let l=0;l<3;l++){assert.equal(revealFor(l,0,.8),0);assert.equal(revealFor(l,1,.8),0);assert.equal(revealFor(l,2,1),1);}
  assert.equal(revealFor(2,2,.2),.6000000000000001);assert.equal(revealFor(1,2,.2),0);
  assert.equal(playback(599.99,50).round,49);
  const end=playback(600,50);
  assert.deepEqual(end,{round:49,phase:2,part:1,layer:0});
  assert.equal(cellBlend({layer:0,row:127,col:6},revealFor(0,end.phase,end.part)),1);
});

test('heatmap color scales stay consistent across light and dark themes and match legend stops', () => {
  assert.equal(heat(0, 0.5, 'light'), 'rgb(236,240,241)');
  assert.equal(heat(0, 0.5, 'dark'), 'rgb(37,37,36)');
  assert.notEqual(heat(-0.5, 0.5, 'dark'), heat(0, 0.5, 'dark'));
  assert.notEqual(heat(0.5, 0.5, 'dark'), heat(0, 0.5, 'dark'));
  assert.notEqual(heat(-0.5, 0.5, 'dark'), heat(0.5, 0.5, 'dark'));
  // Clamping beyond limit yields identical extreme stop
  assert.equal(heat(5, 0.5, 'dark'), heat(0.5, 0.5, 'dark'));
  assert.equal(heat(-5, 0.5, 'dark'), heat(-0.5, 0.5, 'dark'));
  const darkStops = heatLegendStops('dark');
  assert.equal(darkStops[3], 'rgb(37,37,36)');
  assert.equal(darkStops[0], heat(-0.5, 0.5, 'dark'));
  assert.equal(darkStops[6], heat(0.5, 0.5, 'dark'));
});
