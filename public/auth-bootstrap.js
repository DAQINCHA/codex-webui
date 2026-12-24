import { codexInterfaceMark } from './codex-brand.js';
import { uiError } from './i18n.js';

const $=selector=>document.querySelector(selector);

function start(){
  const gate=$('#passwordGate'),app=$('#app'),input=$('#passwordInput'),confirmInput=$('#passwordConfirmInput'),form=$('#passwordLoginForm'),button=$('#passwordLoginButton'),error=$('#passwordError'),title=$('#passwordTitle');
  let mode=document.querySelector('meta[name="webui-setup"]')?'setup':'login';
  $('#passwordCodexMark').innerHTML=codexInterfaceMark('password-codex-mark');
  if (document.querySelector('meta[name="webui-waiting"]')) {
    title.textContent='等待设置密码';
    error.textContent='请先在允许设置密码的网络中完成设置，再刷新此页。';
    error.hidden=false;
    input.hidden=confirmInput.hidden=button.hidden=true;
    form.onsubmit=event=>event.preventDefault();
    app.inert=true;
    app.setAttribute('aria-hidden','true');
    gate.hidden=false;
    return;
  }
  const configure=()=>{
    const setup=mode==='setup';
    const team=Boolean(document.querySelector('meta[name="webui-team"], meta[name="webui-guest"]'));
    title.textContent=setup?'设置局域网密码':team?'团队登录':'登录';
    gate.setAttribute('aria-label',setup?'Codex WebUI 密码设置':'Codex WebUI 登录');
    input.placeholder=setup?'新密码':team?'团队密码':'密码';
    input.autocomplete=setup?'new-password':'current-password';
    input.minLength=setup?12:0;
    input.maxLength=256;
    confirmInput.hidden=!setup;confirmInput.required=setup;confirmInput.value='';
    button.textContent=setup?'设置密码':'登录';
  };
  configure();gate.hidden=false;app.setAttribute('aria-hidden','true');app.inert=true;requestAnimationFrame(()=>input.focus());
  form.onsubmit=async event=>{
    event.preventDefault();error.hidden=true;
    if(mode==='setup'&&input.value.length<12){error.textContent='密码至少需要 12 个字符';error.hidden=false;input.focus();return}
    if(mode==='setup'&&input.value!==confirmInput.value){error.textContent='两次输入的密码不一致';error.hidden=false;confirmInput.select();return}
    const endpoint=mode==='setup'?'/api/auth/setup':'/api/auth/login';
    button.disabled=true;button.textContent=mode==='setup'?'正在设置密码…':'正在登录…';
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:input.value})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok){
        if(mode==='setup'&&response.status===409){mode='login';input.value='';configure();throw new Error('密码已设置，请登录后继续。');}
        throw new Error(data.error || (mode === 'setup' ? '无法设置密码' : '无法登录'));
      }
      input.value='';confirmInput.value='';
      location.reload();
    }catch(reason){error.textContent=uiError(reason);error.hidden=false;input.select()}
    finally{button.disabled=false;button.textContent=mode==='setup'?'设置密码':'登录'}
  };
}

start();
