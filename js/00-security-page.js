/* My security: change password, two-step sign-in (authenticator app) and your recent sign-ins.
   The password and the codes go straight to Supabase Auth. Nothing here stores them. Two-step sign-in must also be switched on in Supabase (docs/IDENTITY_SETTINGS.md). */
{const MS={factors:null,enroll:null,msg:'',err:'',hist:null,busy:false},auth=()=>(typeof SB!=='undefined'&&SB&&SB.auth)?SB.auth:null,
 say=(m,e)=>{MS.msg=e?'':m;MS.err=e?m:'';render()},
 load=async()=>{const a=auth();if(!a||!a.mfa){MS.factors=[];return}try{const r=await a.mfa.listFactors();MS.factors=(r.data&&r.data.totp||[]).filter(f=>f.status==='verified')}catch(x){MS.factors=[]}
  try{MS.hist=(await API.get('/auth/history?limit=15')).rows}catch(x){MS.hist=[]}render()};
 window.mfaGate=async()=>{const a=auth();if(!a||!a.mfa)return;let lv;try{lv=(await a.mfa.getAuthenticatorAssuranceLevel()).data}catch(x){return}
  if(!lv||lv.nextLevel!=='aal2'||lv.currentLevel==='aal2')return;
  const f=((await a.mfa.listFactors()).data||{}).totp||[],fac=f.find(x=>x.status==='verified');if(!fac)return;
  for(let i=0;i<3;i++){const code=prompt('Enter the 6-digit code from your authenticator app'+(i?' (try again)':''));if(code===null)break;
   const ch=await a.mfa.challenge({factorId:fac.id});if(ch.error)throw new Error(ch.error.message);
   const v=await a.mfa.verify({factorId:fac.id,challengeId:ch.data.id,code:String(code).replace(/\s/g,'')});if(!v.error)return}
  try{await a.signOut()}catch(x){}throw new Error('The sign-in code was not accepted')};
 window.mePw=async()=>{const p=document.getElementById('me_p1').value,q=document.getElementById('me_p2').value;if(p.length<10)return say('The password must be at least 10 characters.',1);if(p!==q)return say('The two passwords do not match.',1);
  try{const r=await auth().updateUser({password:p});if(r.error)throw new Error(r.error.message);say('Password changed.')}catch(x){say(x.message,1)}};
 window.meMfaStart=async()=>{try{const r=await auth().mfa.enroll({factorType:'totp',friendlyName:'Authenticator '+new Date().toISOString().slice(0,10)});if(r.error)throw new Error(r.error.message);MS.enroll={id:r.data.id,qr:r.data.totp.qr_code,secret:r.data.totp.secret};MS.msg=MS.err='';render()}catch(x){say(/not enabled|disabled/i.test(x.message)?'Two-step sign-in is not switched on in Supabase yet. Ask the administrator (Authentication, Multi-factor).':x.message,1)}};
 window.meMfaDone=async()=>{const code=document.getElementById('me_code').value.replace(/\s/g,'');if(!/^\d{6}$/.test(code))return say('Enter the 6 digits shown in your app.',1);
  try{const a=auth().mfa,ch=await a.challenge({factorId:MS.enroll.id});if(ch.error)throw new Error(ch.error.message);const v=await a.verify({factorId:MS.enroll.id,challengeId:ch.data.id,code});if(v.error)throw new Error(v.error.message);MS.enroll=null;await load();say('Two-step sign-in is on. You will be asked for a code each time you sign in.')}catch(x){say(x.message,1)}};
 window.meMfaCancel=async()=>{try{if(MS.enroll)await auth().mfa.unenroll({factorId:MS.enroll.id})}catch(x){}MS.enroll=null;render()};
 window.meMfaOff=async id=>{if(!confirm('Turn off two-step sign-in for your account?'))return;try{const r=await auth().mfa.unenroll({factorId:id});if(r.error)throw new Error(r.error.message);await load();say('Two-step sign-in is off.')}catch(x){say(x.message,1)}};
 window.mePage=()=>{if(MS.factors===null&&!MS.busy){MS.busy=true;load().finally(()=>{MS.busy=false})}
  const f=MS.factors||[],h=MS.hist||[];
  return `<h2>My security</h2>${MS.err?`<p class="er">${esc(MS.err)}</p>`:''}${MS.msg?`<p class="ok">${esc(MS.msg)}</p>`:''}
  <div class="pn"><h3>Change my password</h3><label>New password (at least 10 characters)<input id="me_p1" type="password" autocomplete="new-password"></label><label>Type it again<input id="me_p2" type="password" autocomplete="new-password"></label><div class="tb"><button onclick="mePw()">Change password</button></div></div>
  <div class="pn"><h3>Two-step sign-in</h3>${MS.enroll?`<p>1. Open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy) and scan this picture, or type the key.</p><p><img alt="Scan this code" src="${esc(MS.enroll.qr)}" style="width:180px;height:180px;background:#fff"></p><p class="mu">Key: <b>${esc(MS.enroll.secret)}</b></p><label>2. Enter the 6 digits the app shows<input id="me_code" inputmode="numeric" maxlength="7" autocomplete="one-time-code"></label><div class="tb"><button onclick="meMfaDone()">Turn on</button><button class="b2" onclick="meMfaCancel()">Cancel</button></div>`
   :f.length?`<p>On. ${f.length} authenticator app${f.length>1?'s':''} set up.</p>${f.map(x=>`<div class="tb"><span class="mu">${esc(x.friendly_name||'Authenticator')}</span><button class="b2" onclick="meMfaOff('${esc(x.id)}')">Turn off</button></div>`).join('')}`
   :`<p class="mu">Off. Turn it on to be asked for a 6-digit code from your phone each time you sign in.</p><div class="tb"><button onclick="meMfaStart()">Set up</button></div>`}</div>
  <div class="pn"><h3>My recent sign-ins</h3>${h.length?`<div class="tw"><table><tr><th>When</th><th>What</th><th>From</th></tr>${h.map(r=>`<tr><td>${esc(String(r.at).slice(0,16).replace('T',' '))}</td><td>${esc(r.kind)}</td><td>${esc(r.ip||'')}</td></tr>`).join('')}</table></div>`:'<p class="mu">Nothing recorded yet.</p>'}</div>`};
}
