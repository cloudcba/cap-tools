// A composing IME owns Enter until the candidate is committed. Some Chromium
// IME events have isComposing=false on the commit key but still report 229.
export function bindChatSend(input,send){
  let composing=false;
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;});
  input.addEventListener('blur',()=>{composing=false;});
  input.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.key!=='Enter'||event.shiftKey||event.altKey||
      composing||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(!event.repeat)send();
  });
}
