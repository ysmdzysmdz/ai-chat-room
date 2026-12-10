import React,{useLayoutEffect,useRef} from 'react';
import {EditorState,Compartment,RangeSet} from '@codemirror/state';
import {EditorView,Decoration,keymap,placeholder} from '@codemirror/view';
import {defaultKeymap,history,historyKeymap} from '@codemirror/commands';
import {markdown} from '@codemirror/lang-markdown';
import {syntaxTree} from '@codemirror/language';

function formatting(state) {
  const marks=[], hidden=[];
  const hide=(from,to)=>{
    if (to>from) hidden.push(Decoration.replace({}).range(from,to));
  };
  syntaxTree(state).iterate({enter({name,from,to,node}) {
    const tag={StrongEmphasis:'strong',Emphasis:'em',InlineCode:'code'}[name];
    if (tag) marks.push(Decoration.mark({tagName:tag}).range(from,to));
    if (name==='EmphasisMark' || name==='CodeMark') hide(from,to);
    if (/^ATXHeading/.test(name)) marks.push(Decoration.mark({class:'draft-heading'}).range(from,to));
    if (name==='HeaderMark' || name==='QuoteMark') hide(from,to);
    if (name==='Blockquote') marks.push(Decoration.mark({class:'draft-quote'}).range(from,to));
    if (name==='ListMark' && /^[-*+]$/.test(state.sliceDoc(from,to)))
      marks.push(Decoration.mark({class:'draft-bullet'}).range(from,to));
    if (name==='Link') {
      const url=node.getChild('URL'), close=node.getChildren('LinkMark')[1];
      if (!url || !close || close.from<=from+1) return;
      hide(from,from+1); hide(close.from,to);
      marks.push(Decoration.mark({class:'draft-link',attributes:{'data-destination':state.sliceDoc(url.from,url.to).replace(/^<|>$/g,'')}}).range(from+1,close.from));
      return false;
    }
  }});
  return {all:Decoration.set([...marks,...hidden],true),hidden:RangeSet.of(hidden,true)};
}

export default function MarkdownInput({input,value,busy,onEdit,onKeyDown,onPaste,onBlur,onLink}) {
  const host=useRef(null),view=useRef(null),latest=useRef(null),readOnly=useRef(new Compartment());
  latest.current={onEdit,onLink,busy};
  useLayoutEffect(()=>{
    const editor=new EditorView({parent:host.current,state:EditorState.create({doc:value,extensions:[
      markdown(),history(),keymap.of([...defaultKeymap,...historyKeymap]),EditorView.lineWrapping,
      placeholder('输入消息，或 @成员 分配任务…'),
      EditorView.contentAttributes.of({'aria-label':'群消息','role':'textbox','aria-multiline':'true'}),
      readOnly.current.of(EditorView.editable.of(!busy)),
      EditorView.decorations.compute(['doc'],state=>formatting(state).all),
      EditorView.atomicRanges.of(view=>formatting(view.state).hidden),
      EditorState.transactionFilter.of(tr=>tr.newDoc.length>24000 ? [] : tr),
      EditorView.domEventHandlers({click(event){
        const link=event.target.closest('[data-destination]');
        if(link) latest.current.onLink(link.dataset.destination);
      }}),
      EditorView.updateListener.of(update=>{
        if(update.docChanged || update.selectionSet) latest.current.onEdit(update.state.doc.toString(),update.state.selection.main);
      })
    ]})});
    view.current=editor;
    input.current={
      focus:()=>editor.focus(),
      get selectionStart(){return editor.state.selection.main.from;},
      get selectionEnd(){return editor.state.selection.main.to;},
      setSelectionRange:(anchor,head)=>editor.dispatch({selection:{anchor,head}})
    };
    return ()=>{editor.destroy();view.current=null;input.current=null;};
  },[]);
  useLayoutEffect(()=>{
    const editor=view.current;
    if(editor.state.doc.toString()!==value) editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:value}});
  },[value]);
  useLayoutEffect(()=>{view.current.dispatch({effects:readOnly.current.reconfigure(EditorView.editable.of(!busy))});},[busy]);
  return <div className="markdown-input" ref={host} onKeyDownCapture={onKeyDown} onPasteCapture={onPaste} onBlur={onBlur}/>;
}
