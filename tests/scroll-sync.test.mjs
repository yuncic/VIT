import assert from 'node:assert/strict';
import test from 'node:test';
import { scrollProgress, parseScrollPosition, readEditorPosition, editorTopForPosition, normalizeAnchors, interpolateAnchor } from '../.test-output/scroll-sync.mjs';
const position = (overrides={}) => ({line:10.5,progress:.5,scrollable:true,version:3,...overrides});
function editor({top=0,height=1200,clientHeight=200,heights=[0,20,40,100,120,180]}={}) {
  return {getScrollInfo:()=>({top,height,clientHeight}),lineCount:()=>heights.length-1,
    heightAtLine:(n)=>heights[Math.min(n,heights.length-1)],lineAtHeight:(y)=>Math.max(0,heights.findIndex((h,i)=>heights[i+1]>y&&h<=y)),scrollTo(){}};
}
test('유효한 동기화 메시지만 허용한다',()=>assert.deepEqual(parseScrollPosition(position()),position()));
for (const bad of [null,{},position({line:NaN}),position({line:Infinity}),position({line:-1}),position({progress:NaN}),position({progress:-.1}),position({progress:1.1}),position({scrollable:1}),position({version:1.5}),position({version:-1})]) test('잘못된 위치 '+JSON.stringify(bad),()=>assert.equal(parseScrollPosition(bad),null));
test('줄바꿈된 원문 행의 내부 위치를 계산한다',()=>{const s=readEditorPosition(editor({top:70}),3);assert.equal(s.line,2.5);assert.equal(s.version,3);assert.equal(s.scrollable,true);assert.equal(s.progress,.07);});
test('미리보기에서 같은 행 내부로 돌아온다',()=>assert.equal(editorTopForPosition(editor(),position({line:2.5})),70));
test('원문 처음은 0으로 고정한다',()=>assert.equal(editorTopForPosition(editor(),position({progress:0})),0));
test('원문 끝은 실제 스크롤 최댓값으로 고정한다',()=>assert.equal(editorTopForPosition(editor(),position({progress:1})),1000));
test('짧은 원문에서는 음수 스크롤이 없다',()=>{const cm=editor({height:100,clientHeight:200});assert.equal(readEditorPosition(cm,0).scrollable,false);assert.equal(editorTopForPosition(cm,position()),0);});
test('원문의 탄성 스크롤은 범위 안으로 정규화한다',()=>assert.equal(readEditorPosition(editor({top:-100}),0).progress,0));
test('범위 밖 행을 입력해도 스크롤 범위를 넘지 않는다',()=>assert.ok(editorTopForPosition(editor(),position({line:100000}))<=1000));
test('중첩 블록·숨김·잘못된 스킨 위치를 정리한다',()=>assert.deepEqual(normalizeAnchors([{line:0,top:150},{line:5,top:300},{line:5,top:310},{line:3,top:200},{line:6,top:100},{line:9,top:NaN}],10,1000),[{line:0,top:0},{line:3,top:200},{line:5,top:300},{line:10,top:1000}]));
test('정렬되지 않은 입력도 원본을 변경하지 않는다',()=>{const a=[{line:5,top:300},{line:2,top:200}];normalizeAnchors(a,10,1000);assert.equal(a[0].line,5);});
test('큰 이미지 전후는 전체 높이 비율이 아닌 본문 행에 맞춘다',()=>{const a=normalizeAnchors([{line:10,top:100},{line:20,top:1500}],30,1700);assert.equal(interpolateAnchor(a,15,'line'),800);assert.equal(interpolateAnchor(a,800,'top'),15);});
test('처음과 끝을 넘어가는 입력을 제한한다',()=>{const a=normalizeAnchors([],10,100);assert.equal(interpolateAnchor(a,-20,'line'),0);assert.equal(interpolateAnchor(a,20,'line'),100);assert.equal(interpolateAnchor(a,200,'top'),10);});
test('빈 미리보기와 잘못된 숫자도 유한한 위치를 반환한다',()=>{const a=normalizeAnchors([],0,0);assert.equal(interpolateAnchor(a,0,'top'),0);assert.equal(interpolateAnchor([],2,'line'),0);assert.equal(interpolateAnchor(a,NaN,'line'),0);});
test('연속된 높이가 같은 블록에도 NaN이 없다',()=>{const a=normalizeAnchors([{line:1,top:0},{line:3,top:20}],5,50);for(let top=0;top<50;top++)assert.ok(Number.isFinite(interpolateAnchor(a,top,'top')));});

test("고해상도 화면의 반 픽셀 끝점은 정확한 시작·끝으로 보정한다",()=>{assert.equal(scrollProgress(.5,1000),0);assert.equal(scrollProgress(999.5,1000),1);assert.equal(scrollProgress(500,1000),.5);});
