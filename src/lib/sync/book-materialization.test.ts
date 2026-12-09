/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { appendChange, emptyJournal } from './journal';
import { projectBook } from './book-materialization';

const id = 'a'.repeat(64), key = id + '/book';
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const original = {title:'Title',author:'Author',filename:'a.epub'};
const edited = {...original,title:'Remote'};
const initial = () => appendChange(emptyJournal(),{kind:'book',bookId:id,value:original},uuid(1),[]);
const changed = () => appendChange(initial(),{kind:'book',bookId:id,value:edited},uuid(2),[uuid(1)]);

describe('remote book projection',()=>{
  it('plans a new download without acknowledging a remote operation',()=>{
    const observed = {};
    expect(projectBook(initial(),id,null,observed)).toEqual({
      kind:'download',book:{id,...original},observedOperation:uuid(1),
    });
    expect(observed).toEqual({});
  });
  it('updates metadata only when the local book matches its observed version',()=>{
    const local = {id,...original};
    expect(projectBook(changed(),id,local,{[key]:uuid(1)})).toEqual({
      kind:'update',book:{id,...edited},observedOperation:uuid(2),
    });
    expect(local.title).toBe('Title');
    expect(projectBook(changed(),id,{id,...edited},{[key]:uuid(2)})).toEqual({kind:'unchanged'});
  });
  it('preserves local divergence and unobserved catalog entries',()=>{
    expect(projectBook(changed(),id,{id,...original,title:'Local'},{[key]:uuid(1)}))
      .toEqual({kind:'deferred',reason:'local-divergence'});
    expect(projectBook(initial(),id,{id,...original},{})).toEqual({kind:'deferred',reason:'local-divergence'});
  });
  it('does not restore a previously observed missing book implicitly',()=>{
    expect(projectBook(changed(),id,null,{[key]:uuid(1)}))
      .toEqual({kind:'deferred',reason:'previously-observed-absence'});
  });
  it('defers tombstones and concurrent edit/delete heads without deleting or downloading',()=>{
    const deleted = appendChange(initial(),{kind:'book',bookId:id,value:null},uuid(3),[uuid(1)]);
    const conflict = appendChange(deleted,{kind:'book',bookId:id,value:edited},uuid(2),[uuid(1)]);
    expect(projectBook(deleted,id,{id,...original},{[key]:uuid(1)})).toEqual({kind:'deferred',reason:'tombstone'});
    expect(projectBook(conflict,id,null,{})).toEqual({kind:'deferred',reason:'conflict'});
  });
  it('distinguishes missing history from invalid identities or observed mappings',()=>{
    expect(projectBook(emptyJournal(),id,null,{})).toEqual({kind:'unchanged'});
    expect(()=>projectBook(initial(),'invalid',null,{})).toThrow('identity');
    expect(()=>projectBook(initial(),id,{id:'b'.repeat(64),...original},{})).toThrow('identity');
    expect(()=>projectBook(initial(),id,null,{[key]:uuid(99)})).toThrow('observed');
  });
});
