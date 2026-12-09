/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { appendChange, emptyJournal } from './journal';
import { projectHighlights } from './materialization';
import { emptyState, type Highlight } from '../model';

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const bookId = 'a'.repeat(64), highlightId = uuid(100);
const key = bookId + '/highlight/' + highlightId;
const original: Highlight = {id:highlightId,cfi:'epubcfi(/6/2)',section:0,
  chapter:'One',offset:0,text:'Quote',note:'Original',createdAt:'2026-12-08'};
const book = () => appendChange(emptyJournal(),{kind:'book',bookId,
  value:{title:'Title',author:'Author',filename:'a.epub'}},uuid(1),[]);
const initial = () => appendChange(book(),{kind:'highlight',bookId,highlightId,value:original},uuid(2),[]);
const edit = {...original,note:'Remote'};

describe('remote highlight materialization projection',()=>{
  it('adds a remote-only highlight without changing local progress',()=>{
    const state = {...emptyState(bookId),cfi:'epubcfi(/6/4)',wordsPerMinute:280};
    const result = projectHighlights(initial(),state,{});
    expect(result.state).toEqual({...state,highlights:[original]});
    expect(state.highlights).toEqual([]);
    expect(result.observedUpdates).toEqual({[key]:uuid(2)});
    expect(projectHighlights(initial(),result.state,result.observedUpdates).observedUpdates).toEqual({});
  });
  it('applies a causally newer edit and then a tombstone',()=>{
    const journal = appendChange(initial(),{kind:'highlight',bookId,highlightId,value:edit},uuid(3),[uuid(2)]);
    const state = {...emptyState(bookId),highlights:[original]};
    const result = projectHighlights(journal,state,{[key]:uuid(2)});
    expect(result.state.highlights).toEqual([edit]);
    const removed = appendChange(journal,{kind:'highlight',bookId,highlightId,value:null},uuid(4),[uuid(3)]);
    const deletion = projectHighlights(removed,result.state,result.observedUpdates);
    expect(deletion.state.highlights).toEqual([]);
    expect(deletion.observedUpdates).toEqual({[key]:uuid(4)});
  });
  it('preserves local state when remote edit and delete conflict',()=>{
    const journal = appendChange(appendChange(initial(),{kind:'highlight',bookId,highlightId,value:edit},
      uuid(3),[uuid(2)]),{kind:'highlight',bookId,highlightId,value:null},uuid(4),[uuid(2)]);
    const state = {...emptyState(bookId),highlights:[original]};
    expect(projectHighlights(journal,state,{[key]:uuid(2)})).toEqual({state,observedUpdates:{},deferred:[key]});
  });
  it('defers uncaptured local edits or unobserved existing values',()=>{
    const journal = appendChange(initial(),{kind:'highlight',bookId,highlightId,value:edit},uuid(3),[uuid(2)]);
    const state = {...emptyState(bookId),highlights:[{...original,note:'Local'}]};
    expect(projectHighlights(journal,state,{[key]:uuid(2)}).deferred).toEqual([key]);
    expect(projectHighlights(journal,state,{}).state).toBe(state);
  });
  it('does not materialize highlights for a deleted or conflicted book',()=>{
    const removed = appendChange(initial(),{kind:'book',bookId,value:null},uuid(3),[uuid(1)]);
    const state = emptyState(bookId);
    expect(projectHighlights(removed,state,{})).toEqual({state,observedUpdates:{},deferred:[bookId+'/book']});
    const conflicted = appendChange(removed,{kind:'book',bookId,
      value:{title:'Other',author:'Author',filename:'b.epub'}},uuid(4),[uuid(1)]);
    expect(projectHighlights(conflicted,state,{}).state).toBe(state);
  });
});
