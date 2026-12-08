/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { appendChange, decodeJournal, emptyJournal, encodeJournal, entityKey, heads, mergeJournals, type Change } from './journal';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const bookId = 'a'.repeat(64);
const highlightId = id(100);
const highlight = (note: string): Change => ({ kind:'highlight',bookId,highlightId,value:{
  id:highlightId,cfi:'epubcfi(/6/2)',section:0,offset:10,chapter:'Chapter',text:'Quote',note,createdAt:'2026-12-08',
}});
const original = appendChange(emptyJournal(),highlight('original'),id(1),[]);
describe('causal sync journal', () => {
  it('merges independent edits, is commutative and idempotent', () => {
    const a = appendChange(original,highlight('A'),id(2),[id(1)]);
    const b = appendChange(original,{kind:'book',bookId,value:{title:'Title',author:'Author',filename:'a.epub'}},id(3),[]);
    const merged = mergeJournals(a,b);
    expect(encodeJournal(merged)).toBe(encodeJournal(mergeJournals(b,a,a)));
    expect(heads(merged).size).toBe(2);
  });
  it('retains concurrent note edits instead of overwriting one', () => {
    const a = appendChange(original,highlight('A'),id(2),[id(1)]);
    const b = appendChange(original,highlight('B'),id(3),[id(1)]);
    const merged = mergeJournals(a,b);
    expect(heads(merged).get(entityKey(highlight('')))?.map(op => op.value)).toEqual([highlight('A').value,highlight('B').value]);
    const resolved = appendChange(merged,highlight('Both'),id(4),[id(2),id(3)]);
    expect(heads(resolved).get(entityKey(highlight('')))?.map(op => op.value)).toEqual([highlight('Both').value]);
  });
  it('retains a concurrent deletion and edit; replay cannot resurrect an observed deletion', () => {
    const removed = appendChange(original,{kind:'highlight',bookId,highlightId,value:null},id(2),[id(1)]);
    expect(heads(mergeJournals(original,removed)).get(entityKey(highlight('')))?.[0].value).toBeNull();
    const edited = appendChange(original,highlight('offline edit'),id(3),[id(1)]);
    expect(heads(mergeJournals(removed,edited)).get(entityKey(highlight('')))).toHaveLength(2);
  });
  it('keeps progress per device, without choosing by clock or farthest position', () => {
    const progress = (deviceId: string, cfi: string): Change => ({kind:'progress',bookId,deviceId,value:{cfi,wordsPerMinute:225,readAt:'2026-12-08T10:00:00Z'}});
    const a = appendChange(emptyJournal(),progress(id(50),'later-page'),id(1),[]);
    const b = appendChange(emptyJournal(),progress(id(51),'earlier-page'),id(2),[]);
    expect(heads(mergeJournals(a,b)).size).toBe(2);
  });
  it('rejects identity collisions, unknown parents, cycles, unknown fields and versions', () => {
    expect(() => mergeJournals(original,appendChange(emptyJournal(),highlight('different'),id(1),[]))).toThrow('identity');
    expect(() => appendChange(original,highlight('new'),id(2),[id(99)])).toThrow('Unknown');
    const op = original.operations[0];
    expect(() => decodeJournal(JSON.stringify({version:1,operations:[{...op,parents:[id(1)]}]}))).toThrow('Cyclic');
    expect(() => decodeJournal(JSON.stringify({version:1,operations:[{...op,unexpected:true}]}))).toThrow('Unknown');
    expect(() => decodeJournal('{"version":2,"operations":[]}')).toThrow('Unsupported');
    expect(decodeJournal(encodeJournal(original))).toEqual(original);
  });
});
