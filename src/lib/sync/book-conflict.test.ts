/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { appendChange, emptyJournal, heads, withBookDefaults } from './journal';
import { planBookConflict, type BookConflictSelection } from './book-conflict';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const bookId = 'a'.repeat(64);
const metadata = withBookDefaults({title:'Title',author:'Author',filename:'a.epub'});
const live = appendChange(emptyJournal(),{kind:'book',bookId,value:metadata},id(1),[]);
const conflict = appendChange(live,{kind:'book',bookId,value:null},id(2),[]);
const selection: BookConflictSelection = {
  revision:7,bookId,headIds:[id(2),id(1)],selectedId:id(1),
};

describe('explicit book conflict planning', () => {
  it('retains the chosen metadata and names every reviewed head as a parent', () => {
    const plan = planBookConflict(conflict,selection);
    expect(plan).toEqual({change:{kind:'book',bookId,value:metadata},parents:[id(1),id(2)]});
    if (!plan) throw new Error('Expected plan');
    const resolved = appendChange(conflict,plan.change,id(3),plan.parents);
    expect(heads(resolved).get(bookId+'/book')).toEqual([{...plan.change,id:id(3),parents:plan.parents}]);
    expect(heads(conflict).get(bookId+'/book')).toHaveLength(2);
  });

  it('represents an explicitly selected deletion only as a causal tombstone', () => {
    expect(planBookConflict(conflict,{...selection,selectedId:id(2)}))
      .toEqual({change:{kind:'book',bookId,value:null},parents:[id(1),id(2)]});
  });

  it('refuses incomplete, duplicated, foreign or already superseded choices', () => {
    expect(planBookConflict(conflict,{...selection,headIds:[id(1)]})).toBeNull();
    expect(planBookConflict(conflict,{...selection,headIds:[id(1),id(1)]})).toBeNull();
    expect(planBookConflict(conflict,{...selection,selectedId:id(9)})).toBeNull();
    expect(planBookConflict(conflict,{...selection,bookId:'b'.repeat(64)})).toBeNull();
    expect(planBookConflict(live,selection)).toBeNull();
    const advanced = appendChange(conflict,{kind:'book',bookId,value:metadata},id(3),[id(1)]);
    expect(planBookConflict(advanced,selection)).toBeNull();
  });

  it('does not silently resolve only a subset when the parent limit is exceeded', () => {
    let journal = emptyJournal();
    const headIds = Array.from({length:129},(_,index)=>id(index+1));
    for (const headId of headIds) journal = appendChange(journal,{kind:'book',bookId,value:metadata},headId,[]);
    expect(planBookConflict(journal,{...selection,headIds})).toBeNull();
  });
});
