'use strict';
var groupApps = require('./app-groups.js');
var componentAvailability = require('./component-actions.js').availability;
var quickGroups = require('./quick-settings.js').GROUPS;
var quickStateFn = require('./quick-settings.js').state;
var verifiedDisableIds = require('./debloat.js').VERIFIED_GLOBAL_IDS.concat(require('./quick-settings.js').ALLOWED_IDS);
// Small purpose markers share the dashboard's existing 24px outline vocabulary.
var sectionIcons={
 update:'<path d="M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"/>',
 storage:'<path d="m5 4-3 9v7h20v-7l-3-9H5ZM2 13h20M6 17h.01M10 17h.01"/>',
 firmware:'<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/>',experimental:'<path d="M9 3h6M10 3v6l-5.2 9.1A2 2 0 0 0 6.5 21h11a2 2 0 0 0 1.7-2.9L14 9V3"/><path d="M7.4 15h9.2"/>',
 restore:'<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5M3.5 3.8v4.7h4.7M12 7.5V12l3 2"/>',
 remove:'<rect x="6" y="7" width="12" height="14" rx="2"/><path d="M4 7h16M9 7V3h6v4M10 11v6M14 11v6"/>',
 privacy:'<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z"/><path d="m8 8 8 8"/>',
 voice:'<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8"/>',
 disable:'<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
memory:'<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
 home:'<path d="m3 11 9-8 9 8M5 9v12h14V9M9 21v-7h6v7"/>',
 access:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
 tv:'<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
 keys:'<rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="8" r="2"/><path d="M10 15h4M10 18h4"/>',
 preview:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M7 21h10M9 13l2-3 2 2 2-3"/>',
 grid:'<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
 bag:'<path d="M5 8h14l-1 13H6L5 8Z"/><path d="M9 11V6a3 3 0 0 1 6 0v5"/>',
 bar:'<rect x="2" y="11" width="20" height="9" rx="4.5"/><path d="M7 15.5h.01M12 15.5h.01M17 15.5h.01M15 6h5"/>',
 sliders:'<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
 tools:'<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L3.5 17.5l3 3 5.7-5.7a4 4 0 0 0 5.3-5.3L15 12l-2.5-.5L12 9l2.5-2.5Z"/>',
 icons:'<rect x="3" y="3" width="8" height="8" rx="2.5"/><rect x="13" y="3" width="8" height="8" rx="2.5"/><rect x="3" y="13" width="8" height="8" rx="2.5"/><path d="M17 13.5v7M13.5 17h7"/>'
};
// Disable and Uninstall, said the same way in both tabs; the name of the other tab switches to it.
function quickPair(here){var line=function(id,name,text){return '<p>'+(id===here?'<strong>'+name+'</strong>':'<button type="button" class="link-button" data-quick-goto="'+id+'">'+name+'</button>')+': '+text+'</p>'};return '<div class="tab-pair">'+line('memory','Disable','switched off, still on the TV.')+line('uninstall','Uninstall','deleted from the TV, to free space.')+'</div>'}
function sectionIcon(name){return '<svg class="section-icon" viewBox="0 0 24 24" aria-hidden="true">'+sectionIcons[name]+'</svg>'}
// The keys a Remapper shortcut or a Home Assistant rule can send, grouped as on the remote; control.js turns each name into the TV's own key.
var SEND_KEYS=[['Inputs',[['KEY_TV','TV'],['KEY_HDMI1','HDMI 1'],['KEY_HDMI2','HDMI 2'],['KEY_HDMI3','HDMI 3'],['KEY_HDMI4','HDMI 4'],['KEY_DISPLAYPORT','DisplayPort (monitors)']]],
 ['Playback',[['KEY_PLAYPAUSE','Play/Pause'],['KEY_PLAY','Play'],['KEY_PAUSE','Pause'],['KEY_STOP','Stop'],['KEY_REWIND','Rewind'],['KEY_FF','Fast forward']]],
 ['Remote',[['KEY_POWER','Power'],['KEY_HOME','Home'],['KEY_RETURN','Back'],['KEY_EXIT','Exit'],['KEY_UP','Up'],['KEY_DOWN','Down'],['KEY_LEFT','Left'],['KEY_RIGHT','Right'],['KEY_ENTER','OK'],['KEY_VOLUP','Volume up'],['KEY_VOLDOWN','Volume down'],['KEY_MUTE','Mute']]],
 ['Colour keys',[['KEY_RED','Red (A)'],['KEY_GREEN','Green (B)'],['KEY_YELLOW','Yellow (C)'],['KEY_BLUE','Blue (D)']]]];
function keyOptions(includeInputs){return SEND_KEYS.filter(function(g){return includeInputs!==false||g[0]!=='Inputs'}).map(function(g){return '<optgroup label="'+g[0]+'">'+g[1].map(function(k){return '<option value="'+k[0]+'">'+k[1]+'</option>'}).join('')+'</optgroup>'}).join('')}
var sendKeyLabels={};SEND_KEYS.forEach(function(g){g[1].forEach(function(k){sendKeyLabels[k[0]]=k[1]})});
// Dashboard translations (#409). Keys are the English text exactly as the page shows it; a missing key shows the English text,
// so a language can be filled in one section at a time. Only the frame of the page is translated for now: the side menu,
// the page titles and the Quick settings tabs.
var I18N={es:{
 'Quick settings':'Ajustes rápidos','Remapper':'Remapeo','Apps and processes':'Apps y procesos','Resource monitor':'Monitor de recursos',
 'Settings and controls':'Ajustes y controles','DNS blocking':'Bloqueo DNS','Connections':'Conexiones','Session history':'Historial de la sesión',
 'About Vetro':'Acerca de Vetro','Language':'Idioma','Close menu ×':'Cerrar menú ×','Preview':'Beta','Main':'Principal',
 'Vetro UI · Launcher, live TV, on-screen displays':'Vetro UI · Launcher, TV en directo, elementos en pantalla',
 'Vetro Shards · Plugin system':'Vetro Shards · Sistema de complementos',
 'Privacy and ads':'Privacidad y anuncios','Voice':'Voz','Disable':'Desactivar','Uninstall':'Desinstalar','Developer settings':'Opciones de desarrollador',
 'The launcher, live TV and on-screen displays that Vetro draws on the TV.':'El launcher, la TV en directo y los elementos en pantalla que Vetro dibuja en la TV.',
 'Plugins written by other people. They run on your TV with Vetro’s own access.':'Complementos escritos por otras personas. Se ejecutan en tu TV con el mismo acceso que Vetro.',
 'Privacy, background services and maintenance.':'Privacidad, servicios en segundo plano y mantenimiento.',
 'Changes made in this session.':'Cambios hechos en esta sesión.',
 'The TV in Home Assistant, through an MQTT broker.':'La TV en Home Assistant, a través de un broker MQTT.',
 'Picture, sound, network and privacy values, device information and remote keys.':'Valores de imagen, sonido, red y privacidad, información del dispositivo y teclas del mando.',
 'Blocks domains without changing DNS servers.':'Bloquea dominios sin cambiar los servidores DNS.',
 'Resource usage. Live updates run for 2 minutes.':'Uso de recursos. Las actualizaciones en vivo duran 2 minutos.',
 'Processes':'Procesos','Refreshed every 10 seconds during live updates.':'Se actualiza cada 10 segundos durante las actualizaciones en vivo.',
 'Apps, running processes and what starts with the TV.':'Apps, procesos en ejecución y lo que arranca con la TV.',
 'Startup':'Inicio','Startup flags and system services.':'Opciones de arranque y servicios del sistema.',
 'Make a remote button open an app or press another key.':'Haz que un botón del mando abra una app o pulse otra tecla.'
}};
var aboutPhoto=require('./about-photo.js');
var tunerPage=require('./tuner-page.js');
module.exports = function(){return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><title>Vetro · TV manager</title><link rel="icon" href="/icon.png"><style>
/* Tokens: the Vetro design system (app/design-system/tokens.css) first, then the shorter names this page uses. */
:root{color-scheme:dark;--vetro-blue-950: #00115b;--vetro-blue-700: #123bb5;--vetro-blue-600: #0450ef;--vetro-blue-400: #1674fb;--vetro-ice-100: #e1ebfd;--vetro-white: #f5f8ff;--vetro-bg: #080f23;--vetro-surface: #101c35;--vetro-surface-raised: #192943;--vetro-text: var(--vetro-white);--vetro-text-muted: #aab8d1;--vetro-border: #344360;--vetro-control-border: #7183a2;--vetro-warning: #e2b867;--vetro-on-warning: #101c35;--vetro-action: var(--vetro-blue-700);--vetro-action-hover: #0e3095;--vetro-on-action: var(--vetro-white);--vetro-link: #8fbaff;--vetro-focus: #8fbaff;--vetro-gradient-brand: radial-gradient(ellipse at 24% 72%, #1674fb 0%, transparent 52%), radial-gradient(ellipse at 78% 22%, #0450ef 0%, transparent 54%), linear-gradient(135deg, #00115b, #123bb5 52%, #00115b);--vetro-gradient-blue: linear-gradient(135deg, #00115b 0%, #123bb5 48%, #1674fb 100%);--vetro-gradient-glass: linear-gradient(145deg, rgba(245, 248, 255, .16), rgba(225, 235, 253, .04) 55%, rgba(245, 248, 255, .10));--vetro-glass-fill: rgba(16, 28, 53, .88);--vetro-glass-edge: rgba(225, 235, 253, .22);--vetro-glass-blur: 16px;--vetro-shadow: 0 12px 32px rgba(0, 8, 35, .24);--vetro-font: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;--vetro-font-mono: ui-monospace, SFMono-Regular, Consolas, monospace;--vetro-text-small: .875rem;--vetro-text-body: 1rem;--vetro-text-section: 1.125rem;--vetro-prose-measure: 56ch;--vetro-text-title: 1.5rem;--vetro-text-display: 2.5rem;--vetro-weight-regular: 400;--vetro-weight-medium: 500;--vetro-line-body: 1.5;--vetro-line-heading: 1.15;--vetro-space-1: 4px;--vetro-space-2: 8px;--vetro-space-3: 12px;--vetro-space-4: 16px;--vetro-space-6: 24px;--vetro-space-8: 32px;--vetro-space-12: 48px;--vetro-radius-control: 8px;--vetro-radius-surface: 16px;--vetro-column-min: 26rem;--vetro-control-height: 44px;--vetro-focus-width: 2px;--vetro-focus-offset: 3px;--vetro-duration-fast: 120ms;--vetro-duration-normal: 200ms;--vetro-ease: cubic-bezier(.2, 0, 0, 1);--bg:var(--vetro-bg);--surface:var(--vetro-surface);--raised:var(--vetro-surface-raised);--border:var(--vetro-border);--text:var(--vetro-text);--muted:var(--vetro-text-muted);--accent-rgb:143,186,255;--ok-rgb:127,203,160;--warn-rgb:226,184,103;--danger-rgb:239,138,128;--accent:var(--vetro-link);--ok:rgb(var(--ok-rgb));--warn:var(--vetro-warning);--danger:rgb(var(--danger-rgb));--accent-soft:rgba(var(--accent-rgb),.14);--ok-soft:rgba(var(--ok-rgb),.12);--warn-soft:rgba(var(--warn-rgb),.12);--danger-soft:rgba(var(--danger-rgb),.12);--accent-line:rgba(var(--accent-rgb),.4);--ok-line:rgba(var(--ok-rgb),.4);--warn-line:rgba(var(--warn-rgb),.4);--danger-line:rgba(var(--danger-rgb),.4);--on-accent:var(--vetro-blue-950);--overlay:rgba(0,8,35,.62);--s1:var(--vetro-space-1);--s2:var(--vetro-space-2);--s3:var(--vetro-space-3);--s4:var(--vetro-space-4);--s5:var(--vetro-space-6);--r:var(--vetro-radius-control);--r-surface:var(--vetro-radius-surface);--pill:999px;--fs-s:var(--vetro-text-small);--fs-m:var(--vetro-text-body);--fs-l:var(--vetro-text-section);--fs-xl:var(--vetro-text-title);--safe-top:env(safe-area-inset-top,0px);--safe-right:env(safe-area-inset-right,0px);--safe-bottom:env(safe-area-inset-bottom,0px);--safe-left:env(safe-area-inset-left,0px);--scroll-clearance:calc(72px + var(--safe-top));--side:clamp(256px,16rem,352px);--font-ui:var(--vetro-font);--font-mono:var(--vetro-font-mono)}
@media (prefers-reduced-motion: reduce){:root{--vetro-duration-fast:0ms;--vetro-duration-normal:0ms}}
/* Base */
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:var(--fs-m)/1.5 var(--font-ui);-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,p{margin:0}
h1,h2,h3,h4{text-wrap:balance;overflow-wrap:anywhere}
p{text-wrap:pretty;overflow-wrap:anywhere}
.panel>p,.box>p,.panel>ol.steps,.quick-group>ol.steps{max-width:var(--vetro-prose-measure)}
h1{font-size:var(--fs-xl);font-weight:500;letter-spacing:0;line-height:1.2}
h2{font-size:var(--fs-l);font-weight:500}
h3{font-size:var(--fs-m);font-weight:500}
h4{font-size:var(--fs-s);font-weight:500;color:var(--muted)}
a{color:var(--accent)}
code{font-family:var(--font-mono);font-size:var(--fs-s)}
.muted{color:var(--muted)}
.notice,.section-note{color:var(--muted);font-size:var(--fs-s);line-height:1.6;max-width:var(--vetro-prose-measure)}
.steps{max-width:var(--vetro-prose-measure);overflow-wrap:anywhere}
.steps li{text-wrap:pretty}
.section-note{margin:0 0 var(--s3)}
[hidden]{display:none!important}
/* Controls */
input[type=file]{height:auto;max-width:100%;padding:var(--s2);color:var(--muted);font-size:var(--fs-s)}
input[type=file]::file-selector-button{min-height:44px;height:auto;margin-right:var(--s3);padding:0 var(--s3);border:1px solid var(--vetro-control-border);border-radius:var(--r);background:var(--surface);color:var(--text);font:inherit;cursor:pointer}
button,input,select,textarea{font:inherit;color:var(--text);border:1px solid var(--vetro-control-border);border-radius:var(--r);background:var(--raised)}
button,select,input:not([type=checkbox]){min-height:var(--vetro-control-height);height:auto;padding:var(--s2) var(--s4)}
input:not([type=checkbox]),select,textarea{font-size:var(--fs-m)}
select:not([multiple]):not([size]){appearance:none;-webkit-appearance:none;padding-right:44px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' fill='none' stroke='%23aab8d1' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 14px center;background-size:16px 16px}
select:disabled{opacity:.45;cursor:default}
button{cursor:pointer;max-width:100%;overflow-wrap:anywhere;scroll-margin-block:var(--scroll-clearance)}
input,select,textarea{caret-color:var(--accent);scroll-margin-block:var(--scroll-clearance)}
::selection{background:var(--accent);color:var(--on-accent)}
a{text-underline-offset:.18em}
.sidebar,.drawer,.table-wrap{scrollbar-color:var(--vetro-control-border) var(--surface)}
button:hover:not(:disabled){background:var(--border)}
button:disabled{opacity:.45;cursor:default}
input::placeholder,textarea::placeholder{color:var(--muted)}
textarea{width:100%;padding:var(--s3);font:var(--fs-m)/1.5 var(--font-mono);resize:vertical}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible,a:focus-visible{outline:var(--vetro-focus-width) solid var(--vetro-focus);outline-offset:var(--vetro-focus-offset)}
.primary{background:var(--vetro-action);color:var(--vetro-on-action);border-color:var(--vetro-action);font-weight:500}
.primary:hover:not(:disabled){background:var(--vetro-action-hover);border-color:var(--vetro-action-hover)}
.danger,#uninstallComponent,#confirmComponentAction{color:var(--danger);border-color:var(--danger-line);background:var(--danger-soft)}
.danger:hover:not(:disabled),#uninstallComponent:hover:not(:disabled),#confirmComponentAction:hover:not(:disabled){background:var(--danger-soft);border-color:var(--danger)}
#detail .primary:disabled{background:var(--raised);color:var(--muted);border-color:var(--border)}
.switch{display:flex;min-height:44px;width:max-content;max-width:100%;align-items:center;gap:var(--s3);cursor:pointer}
.switch input{appearance:none;-webkit-appearance:none;width:40px;height:24px;margin:0;padding:0;border:1px solid var(--vetro-control-border);border-radius:var(--pill);background:var(--raised);position:relative;flex-shrink:0;cursor:pointer;transition:background var(--vetro-duration-fast) var(--vetro-ease)}
.switch input:before{content:"";position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:var(--muted);transition:transform var(--vetro-duration-fast) var(--vetro-ease),background var(--vetro-duration-fast) var(--vetro-ease)}
.switch input:checked{background:var(--vetro-action);border-color:var(--vetro-link)}
.switch input:checked:before{transform:translateX(16px);background:var(--vetro-white)}
.switch input:disabled{opacity:.45;cursor:default}
.switch span{color:var(--text)}
.panel .switch,.box .switch,.drawer .switch{margin:var(--s3) 0 0}
.field{display:grid;gap:var(--s1);margin:var(--s3) 0 0}
.field span{font-size:var(--fs-s);color:var(--muted)}
.field input,.field select{width:100%;min-width:0}
.row{display:flex;gap:var(--s2);flex-wrap:wrap;align-items:center}
.row:has(>.field){gap:var(--s3)}
.row .field,.form-grid .field{margin:0;min-width:0}
.row .field{flex:1 1 200px}
.form-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--s3);margin-top:var(--s3)}
/* Layout */
.sidebar{position:fixed;inset:0 auto 0 0;width:var(--side);background:var(--surface);border-right:1px solid var(--border);display:flex;flex-direction:column;padding:var(--s5) var(--s3);padding-top:max(var(--s5),var(--safe-top));padding-left:max(var(--s3),var(--safe-left));padding-bottom:calc(var(--s5) + var(--safe-bottom));z-index:1;overflow-y:auto}
.brand{display:flex;align-items:center;gap:var(--s3);padding:0 var(--s3) var(--s4)}
.brand img{width:44px;height:44px;border-radius:22%;flex-shrink:0;display:block}
.brand span{font-size:var(--fs-xl);font-weight:500;letter-spacing:0;line-height:1.1}
.brand small{display:block;font-size:var(--fs-s);letter-spacing:0;color:var(--muted);font-weight:400;margin-top:var(--s1)}
.nav-label{font-size:var(--fs-s);color:var(--muted);padding:var(--s4) var(--s3) var(--s1)}
.sidebar nav{display:grid;gap:2px}
.sidebar [data-tab]{display:flex;align-items:center;gap:var(--s3);height:auto;padding:var(--s2) var(--s3);border:0;background:transparent;color:var(--muted);font-size:var(--fs-s);text-align:left;white-space:normal}
.sidebar [data-tab]:hover{background:var(--raised);color:var(--text)}
.sidebar [data-tab][aria-current=page]{background:var(--accent-soft);color:var(--vetro-ice-100);font-weight:500;box-shadow:inset 0 0 0 1px var(--accent-line)}
.sidebar [data-tab] .chip{margin-left:auto;white-space:nowrap;flex-shrink:0}
.sidebar [data-tab] .notice-dot{margin-left:auto;width:8px;height:8px;border-radius:50%;background:var(--accent);flex-shrink:0}
.sidebar svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
.nav-count{margin-left:auto}
.side-low{margin-top:auto;padding-top:var(--s5);display:grid;gap:var(--s1)}
.sidebar .side-low .quiet{font-size:12px;padding:var(--s1) var(--s3);min-height:32px;color:var(--muted);opacity:.9}
.sidebar .side-low .quiet svg{width:15px;height:15px;margin:0 1.5px;opacity:.8}
.sidebar .side-low .quiet[aria-current=page]{opacity:1}
.about-btn{display:flex;align-items:center;gap:var(--s3);width:100%;height:auto;padding:var(--s2) calc(var(--s3) - 1px);border:1px solid var(--border);background:transparent;color:var(--text);font-size:var(--fs-s);text-align:left}
.about-btn:hover{background:var(--raised)}
.sidebar footer{margin-top:var(--s3);padding:var(--s4) var(--s3) 0;border-top:1px solid var(--border);font-size:var(--fs-s);color:var(--muted);display:flex;flex-direction:column;gap:var(--s3)}.lang-row{display:flex;align-items:center;justify-content:space-between;gap:var(--s2)}.sidebar footer .lang-pick{flex-wrap:nowrap;font-size:var(--fs-s)}.sidebar footer .lang-pick button{min-height:28px;padding-inline:var(--s2)}
#connection{display:block;margin-top:var(--s1)}
.live-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--ok);margin-right:var(--s2)}
.main{margin-left:var(--side);padding:var(--s5) 32px 64px;padding-right:max(32px,var(--safe-right));padding-bottom:calc(64px + var(--safe-bottom))}
.page{max-width:1120px;margin:0 auto}
.page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s4);margin-bottom:var(--s5)}
.page-head p{color:var(--muted);margin-top:var(--s1)}
.page-head .actions{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s3);min-width:0;max-width:100%}
.live{font-size:var(--fs-s);color:var(--muted);max-width:100%;overflow-wrap:anywhere}
/* Cards */
.panel,.box,.quick-group,.metric,.operation-log{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-surface);padding:var(--s4) var(--s5)}
.panel>*+*,.box>*+*{margin-top:var(--s3)}
.panel>div:empty,.panel>p:empty,.box>div:empty,.box>p:empty{margin-top:0}
.panel>.section-note,.panel>.notice{margin-bottom:0}
.panel>h3:not(:first-child){margin-top:var(--s5)}
.panel+.panel,.panel+.box,.box+.box,.layout+.box{margin-top:var(--s4)}
.panel-head{display:flex;justify-content:space-between;align-items:center;gap:var(--s3)}
.panel-head small{color:var(--muted);font-size:var(--fs-s)}
.layout,.chart-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s4)}
.layout>.box,.chart-grid>.panel{margin-top:0;min-width:0}
.chart-grid+.panel{margin-top:var(--s4)}
.charts{margin-bottom:var(--s4)}
.empty{padding:var(--s5);text-align:center;color:var(--muted)}
/* Dashboard */
.metric-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--s4);margin-bottom:var(--s4)}
.metric{padding:var(--s4) var(--s5);min-width:0}
.metric .label,.metric small{color:var(--muted);font-size:var(--fs-s)}
.metric .label,.metric small,.metric .value{overflow-wrap:anywhere}
#dashboard{container-type:inline-size}
.metric .value{font-size:var(--fs-xl);font-weight:500;letter-spacing:0;line-height:1.3;margin:var(--s1) 0;font-variant-numeric:tabular-nums}
.metric .value.long{font-size:var(--fs-l);line-height:calc(var(--fs-xl)*1.3)}
.metric small{display:block}
.spark{height:110px;width:100%;display:block;margin-top:var(--s2)}
.spark .gridline{stroke:var(--border);stroke-width:1}
.spark polyline{fill:none;stroke:var(--accent);stroke-width:2;vector-effect:non-scaling-stroke}
.chart-label{display:flex;justify-content:space-between;color:var(--muted);font-size:var(--fs-s);margin-top:var(--s2)}
.core{display:grid;grid-template-columns:48px 1fr 44px;gap:var(--s3);align-items:center;font-size:var(--fs-s);margin:var(--s3) 0}
.bar{height:6px;border-radius:var(--pill);background:var(--raised);overflow:hidden}
.bar i{display:block;height:100%;background:var(--accent)}
dl.plain{margin:0;padding:var(--s1) 0;border:0}
.table-note{display:flex;justify-content:space-between;flex-wrap:wrap;gap:var(--s2);font-size:var(--fs-s);color:var(--muted);margin:var(--s3) 0 var(--s4)}
/* Tables */
.table-wrap{overflow-x:auto;border:1px solid var(--border);border-radius:var(--r);background:var(--surface)}
.table-wrap+.section-note{margin:var(--s3) 0 0}
.panel>.table-wrap{background:transparent}
table{font-size:var(--fs-s);border-collapse:collapse;width:100%;text-align:left;white-space:nowrap}
th,td{padding:var(--s3) var(--s4);border-bottom:1px solid var(--border);vertical-align:middle}
th{font-size:var(--fs-s);font-weight:500;color:var(--muted)}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--raised)}
td.numeric,th.numeric{text-align:right;font-variant-numeric:tabular-nums}
.settings-table td,.app-table td{white-space:normal}
.settings-table td select,.settings-table td input{width:auto;min-width:96px}
.settings-table td button[data-setting]{margin-left:var(--s2)}
.settings-table td>.muted,.settings-table td>div{margin-top:var(--s1);font-size:var(--fs-s)}
.small-mono{font:var(--fs-s) var(--font-mono)}
pre.small-mono{white-space:pre-wrap;overflow-wrap:anywhere;margin:var(--s2) 0 0}
.app-id{display:block}
#dnsCandidates h4{margin-top:var(--s3)}
#dnsCandidates .section-note{margin-bottom:var(--s2)}
#dnsCandidates button,#dnsObserved button{height:auto;margin:0 var(--s1) var(--s1) 0;font-size:var(--fs-s)}
#startupRows .purpose{display:none}
.process-name,.app-name button,.component-row button,.member-list button{height:auto;padding:0;border:0;border-radius:0;background:none;text-align:left}
.process-name{font:var(--fs-s) var(--font-mono)}
.process-name:hover,.app-name button:hover,.member-list button:hover{background:none;color:var(--accent)}
.state{font-size:var(--fs-s);color:var(--muted)}
.app-name{display:flex;gap:var(--s3);align-items:center}
.app-name button{min-width:0;font-weight:500}
.app-name small,.component-row button small{display:block;color:var(--muted);font:var(--fs-s)/1.5 var(--font-mono);font-weight:400;overflow:hidden;text-overflow:ellipsis}
.app-name .purpose{display:block;font-size:var(--fs-s);font-weight:400;color:var(--muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.app-name .caret{display:inline-block;width:14px;color:var(--muted)}
.icon{width:36px;height:36px;border-radius:var(--r);background:var(--raised);flex-shrink:0;display:flex;align-items:center;justify-content:center;color:var(--muted);overflow:hidden;position:relative}
.icon img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:var(--raised)}
.disabled-row{color:var(--muted);background:var(--bg)}
.disabled-row .icon,.disabled-row .app-name img{filter:grayscale(1);opacity:.5}
.disabled-row button{color:var(--muted)}
.component-row{background:var(--bg)}
.component-row td:first-child{padding-left:56px}
.component-row button{width:100%;font-weight:500}
.app-table{table-layout:fixed;min-width:640px}
.app-table .app-name button,.app-table .component-row button{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.app-table th:nth-child(1){width:auto}
.app-table th:nth-child(2){width:140px}
.app-table th:nth-child(3){width:128px}
.app-table th:nth-child(4){width:190px}
.app-table th:nth-child(5),.app-table th:nth-child(6){width:84px}
.app-table.no-sample .proc-col{display:none}
.running-note{display:block;font-size:var(--fs-s);color:var(--ok);margin-top:var(--s1)}
.running-note.off{color:var(--muted)}
.startup-flags{font-size:var(--fs-s)}
.mobile-role{display:none}
/* Chips */
.chip,.tag,.state-chip,.role{display:inline-flex;align-items:center;gap:var(--s1);min-height:24px;padding:2px var(--s2);border:1px solid var(--border);border-radius:var(--pill);font-size:var(--fs-s);line-height:18px;color:var(--muted);max-width:100%;white-space:normal;overflow-wrap:anywhere;vertical-align:middle}
.page-head h1{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s3)}
.page-head h1 .state-chip{font-weight:400}
.root-note{border-left:3px solid var(--border);padding-left:var(--s3)}
.root-note.ok{border-left-color:#3c9a5f}
.root-note.need{border-left-color:#c98a00}
.root-note h2{margin:0 0 var(--s1)}
.root-note ol{margin:var(--s2) 0 0;padding-left:var(--s4)}
.state-chip:before{content:"";flex-shrink:0;width:6px;height:6px;border-radius:50%;background:currentColor}
.tag.good,.tag.running,.state-chip.on{color:var(--ok);border-color:var(--ok-line);background:var(--ok-soft)}
.tag.warn,.tag.mixed,.state-chip.partial,.state-chip.warn,.role-tracking{color:var(--warn);border-color:var(--warn-line);background:var(--warn-soft)}
.role-keep{color:var(--accent);border-color:var(--accent-line);background:var(--accent-soft)}
.disabled-row .tag.running{color:var(--ok)}
/* Toolbars, tabs, filters */
.toolbar{display:flex;gap:var(--s2);align-items:center;flex-wrap:wrap;margin-bottom:var(--s4)}
.toolbar input{flex:1 1 220px;max-width:420px}
.segmented{display:flex;flex-wrap:wrap;gap:var(--s1);padding:var(--s1);background:var(--surface);border:1px solid var(--border);border-radius:var(--r);width:max-content;max-width:100%;margin-bottom:var(--s4)}
.segmented button{height:auto;border:0;background:transparent;color:var(--muted)}
.segmented button:hover:not(:disabled){background:var(--raised);color:var(--text)}
.segmented button[aria-pressed=true],.segmented button[aria-pressed=true]:hover{background:var(--accent-soft);color:var(--accent);font-weight:500}
.filter-chips{display:flex;flex-wrap:wrap;gap:var(--s2);margin:0 0 var(--s3)}
.filter-chips button{height:auto;padding:0 var(--s3);border-radius:var(--pill);font-size:var(--fs-s)}
.filter-chips button span{color:var(--muted);margin-left:var(--s1);font-variant-numeric:tabular-nums}
.filter-chips button[aria-pressed=true]{color:var(--accent);background:var(--accent-soft);border-color:var(--accent-line)}
.debloat-intro{max-width:100ch}
.debloat-intro span{display:inline-block;margin-right:var(--s2)}
/* Quick settings and launcher */
.tabs{display:flex;gap:var(--s1);border-bottom:1px solid var(--border);margin-bottom:var(--s5);overflow:auto hidden;scrollbar-width:none}@media (max-width:620px){.tabs:not(.subtabs){margin-inline:calc(-1 * var(--s4));padding-inline:var(--s4);scroll-padding-inline:var(--s5);background:linear-gradient(90deg,var(--bg) 40%,transparent) left/var(--s5) 100% no-repeat local,linear-gradient(270deg,var(--bg) 40%,transparent) right/var(--s5) 100% no-repeat local,linear-gradient(90deg,var(--vetro-control-border),transparent) left/10px 100% no-repeat scroll,linear-gradient(270deg,var(--vetro-control-border),transparent) right/10px 100% no-repeat scroll}}
.tabs button{flex:none;height:auto;padding:var(--s2) var(--s4);border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--muted);white-space:nowrap;margin-bottom:-1px}
.tabs button:hover{color:var(--text);background:transparent}
.tabs button[aria-selected=true],.tabs button[aria-selected=true]:hover{color:var(--text);font-weight:500;border-bottom-color:var(--accent)}
.stack{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--s4)}
.stack[hidden],.tabs[hidden]{display:none}
.stack>.panel,.stack>.quick-group{margin:0}
.plugin-frame{width:100%;height:calc(100vh - 220px);height:calc(100dvh - 220px);min-height:360px;border:1px solid var(--border);border-radius:var(--r-surface);background:Canvas}
.quick-item .quick-actions{margin-top:var(--s3)}
.quick-group{padding:var(--s4) var(--s5)}
.quick-group ol.steps{margin:var(--s2) 0 var(--s3);padding-left:var(--s5)}.quick-group ol.steps li{margin:0 0 var(--s2);line-height:1.5}
.quick-group>h2{padding:0}
.quick-group>h2+*{margin-top:var(--s3)}
.quick-group>div>.quick-item:first-child{padding-top:0}
.quick-group>div>.quick-item:last-child{padding-bottom:0}
#quickPanel-general{gap:var(--s5);align-items:start}
#quickPanel-general>.general-wide{grid-column:1/-1}
.removal-steps summary{min-height:44px;padding:var(--s2) 0;cursor:pointer;font-weight:500}
.removal-steps .steps{margin-top:var(--s3)}
.quick-group>.quick-callout{margin:var(--s2) 0}
.quick-group>.quick-callout:last-child{margin-bottom:0}
.fw-steps{margin:var(--s2) 0 0;padding-left:1.4em;display:grid;gap:var(--s1);color:var(--muted);font-size:var(--fs-s);line-height:1.6;max-width:var(--vetro-prose-measure)}
.quick-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:var(--s2) var(--s4);padding:var(--s4) 0}
.quick-item+.quick-item{border-top:1px solid var(--border)}
.quick-group>#quickControl+#quickSdb>.quick-item:first-child{margin-top:var(--s4);padding-top:var(--s4);border-top:1px solid var(--border)}
.quick-sub{padding-left:var(--s5)}
.quick-edge{grid-column:1/-1;display:flex;align-items:center;gap:var(--s3);color:var(--muted)}
.quick-item .notice{margin-top:var(--s2)}
.quick-item p{font-size:var(--fs-s);line-height:1.6;color:var(--muted);margin-top:2px;max-width:60ch;text-wrap:pretty}
.quick-item .switch{margin:0;align-self:start}
.quick-item>.switch{margin-top:-10px}
.quick-item .switch span{font-size:var(--fs-s);color:var(--muted);min-width:24px}
.quick-state{display:flex;flex-wrap:wrap;gap:var(--s2);align-items:center;margin-top:var(--s2)}
.quick-state:empty{display:none}
.quick-item details{margin-top:var(--s2);font-size:var(--fs-s)}
.perf-keep{display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:var(--s1) var(--s3);margin-top:var(--s2)}
.perf-keep label{display:flex;gap:var(--s1);align-items:center}
.quick-item summary,.drawer-about summary{cursor:pointer;color:var(--muted);width:max-content;max-width:100%}
.quick-item summary:hover{color:var(--text)}
.member-list{list-style:none;margin:var(--s2) 0 0;padding:0;display:grid;gap:var(--s1)}
.member-list li>span,.rule>div,.rule>span{min-width:0;overflow-wrap:anywhere}
.member-list li{display:flex;align-items:center;justify-content:space-between;gap:var(--s3)}
.member-list button{font:var(--fs-s) var(--font-mono);color:var(--text);overflow-wrap:anywhere}
.quick-callout,.inline-confirm,.component-confirmation{background:var(--warn-soft);border:1px solid var(--warn-line);border-radius:var(--r);padding:var(--s3) var(--s4);font-size:var(--fs-s);line-height:1.6}
.quick-callout{color:var(--warn)}
.file-pick{display:flex;flex-wrap:wrap;max-width:100%;align-items:center;gap:var(--s2);color:var(--muted);font-size:var(--fs-s)}
.file-pick input[type=file]{font:inherit;color:var(--muted);width:100%;max-width:260px;min-width:0;height:auto;padding:0;border:0;background:transparent}
.file-pick input::file-selector-button{font:inherit;min-height:44px;height:auto;padding:var(--s2) var(--s3);margin-right:var(--s2);border:1px solid var(--vetro-control-border);border-radius:var(--r);background:var(--raised);color:var(--text);cursor:pointer}
.inline-confirm{grid-column:1/-1}
.inline-confirm .primary{background:var(--warn);color:var(--vetro-on-warning);border-color:var(--warn)}
.inline-confirm .primary:hover:not(:disabled){background:var(--warn);color:var(--vetro-on-warning);border-color:var(--vetro-on-warning)}
.inline-confirm p,.component-confirmation p{color:var(--text);max-width:var(--vetro-prose-measure);margin:0 0 var(--s3)}
.component-confirmation{margin:var(--s4) 0}
.quick-actions{display:flex;gap:var(--s2);flex-wrap:wrap;margin-top:var(--s3)}
/* Rules, remote, actions */
.rule{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:var(--s3);padding:var(--s3) 0;border-top:1px solid var(--border)}
.rule button{height:auto}
.rule>span:first-child{flex:1 1 240px}
.rule-locked{color:var(--text)}.rule-locked .rkey{vertical-align:middle;margin-right:var(--s1)}.rule-locked .rkey svg{height:1.75rem}.rule-locked .lock-icon{width:16px;height:16px;vertical-align:-3px;margin-right:var(--s1);fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;color:var(--accent)}
.tabs.subtabs{flex-wrap:wrap;margin-inline:0;width:max-content;max-width:100%;overflow:visible;gap:var(--s1);padding:var(--s1);margin-bottom:var(--s4);background:var(--surface);border:1px solid var(--border);border-radius:var(--r)}.tabs.subtabs button{font-size:var(--fs-s);margin:0;padding:var(--s2) var(--s3);border:0;border-radius:calc(var(--r) - 2px)}.tabs.subtabs button:hover{background:var(--raised);color:var(--text)}.tabs.subtabs button[aria-selected=true],.tabs.subtabs button[aria-selected=true]:hover{background:var(--accent-soft);color:var(--accent)}@media(max-width:620px){.tabs.subtabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%}.tabs.subtabs button{white-space:normal;overflow-wrap:anywhere;min-width:0;padding-inline:var(--s1)}}.tab-draft{display:inline-block;margin-left:var(--s2);padding:0 var(--s2);border-radius:var(--pill);background:var(--warn-soft);color:var(--warn);font-size:.75rem;font-weight:500;line-height:1.6;vertical-align:1px}.tab-draft[hidden]{display:none}.zone-split{grid-column:1/-1;margin:0;padding-top:var(--s4);border-top:1px solid var(--border);color:var(--muted);font-size:var(--fs-s)}.zone-split p{margin:0}.zone-split strong{color:var(--text);font-weight:600}.ui-lead{margin:0 0 var(--s3);max-width:var(--vetro-prose-measure)}
.ui-rules{margin:var(--s2) 0 0;padding-left:var(--s5);display:grid;gap:var(--s2)}.ui-rules li{font-size:var(--fs-s);line-height:1.55;color:var(--muted);max-width:var(--vetro-prose-measure)}.ui-rules strong{color:var(--text);font-weight:600}
.quick-callout>p{margin:0}.quick-item .quick-callout p{color:inherit}.quick-callout .quick-actions{margin-top:var(--s2)}
.quick-item .field+.quick-callout,.quick-item .field+.quick-actions,.quick-item .quick-actions+.quick-callout,.quick-item .quick-callout+.inline-confirm{margin-top:var(--s3)}
#keyEvent{font-size:var(--fs-xl);font-weight:500;margin:var(--s4) 0 var(--s2)}
.operation-item{padding:var(--s3) 0;border-top:1px solid var(--border);overflow-wrap:anywhere}
.operation-item p{font-size:var(--fs-s);margin-top:var(--s1)}
.operation-item small{color:var(--muted)}
.operation-item[data-state="warning"] strong{color:var(--warn)}
.operation-item[data-state="success"] strong{color:var(--ok)}
#actionToast{position:fixed;bottom:var(--s4);left:calc(var(--side) + (100% - var(--side))/2);transform:translateX(-50%);max-width:min(440px,calc(100% - 32px));padding:var(--s2) var(--s4);border:1px solid var(--border);border-radius:var(--pill);background:var(--raised);color:var(--text);font-size:var(--fs-s);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;z-index:6;animation:toast-in .15s ease-out}
#actionToast.warning{color:var(--warn);border-color:var(--warn-line);background:var(--warn-soft)}
#actionToast.success{border-color:var(--ok-line)}
@keyframes toast-in{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translate(-50%,0)}}
#feedback{position:fixed;bottom:var(--s5);left:calc(var(--side) + var(--s5));right:max(var(--s5),var(--safe-right));max-width:640px;padding:var(--s3) var(--s4);background:var(--raised);border:1px solid var(--border);border-radius:var(--r);color:var(--text);z-index:5}
/* Drawer */
.overlay{position:fixed;inset:0;background:var(--overlay);z-index:2}
.drawer{position:fixed;inset:0 0 0 auto;width:min(480px,100%);background:var(--surface);border-left:1px solid var(--border);padding:var(--s5);overflow-y:auto;z-index:3}
.drawer h2{margin:var(--s4) 0 var(--s1);overflow-wrap:anywhere}
.drawer .icon{margin-top:var(--s4)}
.drawer .notice{margin-top:var(--s3)}
.drawer code{display:block;color:var(--muted);overflow-wrap:anywhere}
.drawer-about{margin:var(--s3) 0 0;display:grid;gap:var(--s2)}
.drawer-about>p{max-width:60ch}
.drawer-about details{font-size:var(--fs-s)}
.drawer-state{display:flex;flex-wrap:wrap;gap:var(--s4);margin-top:var(--s4)}
.drawer-state strong{margin-left:var(--s2)}
.drawer-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s3)}
.drawer-command button{width:100%}
.drawer-command p{font-size:var(--fs-s);margin:var(--s2) 0 0}
.component-tools{margin-top:var(--s4);border-top:1px solid var(--border);padding-top:var(--s4)}
.component-tools h3{margin:var(--s4) 0 var(--s2)}
.component-tools .drawer-actions+*,.component-tools>.notice,.component-tools>button{margin-top:var(--s3)}
.drawer details summary{cursor:pointer;font-weight:500}
dl{display:grid;grid-template-columns:112px minmax(0,1fr);gap:var(--s2) var(--s3);font-size:var(--fs-s);padding:var(--s4) 0;border-block:1px solid var(--border);margin:var(--s4) 0}
dt{color:var(--muted)}
dd{margin:0;overflow-wrap:anywhere}
.panel>dl{margin:0;padding:var(--s1) 0;border:0}
.deps{padding:var(--s2) 0;border-bottom:1px solid var(--border);font-size:var(--fs-s)}
.deps small{display:block;color:var(--muted)}
/* Responsive */
.topbar,.scrim,.menu-close{display:none}
.topbar .brand-mini{display:flex;align-items:center;gap:var(--s3);font-size:var(--fs-l)}
.topbar .brand-mini img{width:32px;height:32px;border-radius:22%;display:block}
.menu-btn{display:inline-flex;align-items:center;gap:var(--s2);height:auto;padding:var(--s2) var(--s3)}
.menu-btn svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
@media(max-width:1000px){:root{--side:clamp(232px,14.5rem,296px)}.metric-grid,.form-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.chart-grid,.layout{grid-template-columns:1fr}.main{padding:var(--s5) var(--s4) 64px;padding-right:max(var(--s4),var(--safe-right));padding-bottom:calc(64px + var(--safe-bottom))}.app-table .proc-col{display:none}}
@media(max-width:620px),(max-width:1000px) and (max-height:500px) and (pointer:coarse){
 :root{--side:0px}
 .topbar{display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;z-index:3;min-height:56px;padding:var(--s2) var(--s4);padding-top:max(var(--s2),var(--safe-top));padding-right:max(var(--s4),var(--safe-right));padding-left:max(var(--s4),var(--safe-left));background:var(--surface);border-bottom:1px solid var(--border)}
 .sidebar{width:min(300px,86vw);padding:var(--s4) var(--s3);padding-top:max(var(--s4),var(--safe-top));padding-right:max(var(--s3),var(--safe-right));padding-bottom:max(var(--s4),var(--safe-bottom));padding-left:max(var(--s3),var(--safe-left));z-index:5;transform:translateX(-100%);visibility:hidden;transition:transform var(--vetro-duration-normal) var(--vetro-ease),visibility 0s linear var(--vetro-duration-normal)}
 .nav-open .sidebar{transform:none;visibility:visible;transition:transform var(--vetro-duration-normal) var(--vetro-ease),visibility 0s}
 .scrim{display:block;position:fixed;inset:0;z-index:4;background:var(--overlay);opacity:0;pointer-events:none;transition:opacity var(--vetro-duration-normal) var(--vetro-ease)}
 .nav-open .scrim{opacity:1;pointer-events:auto}
 body.nav-open{overflow:hidden}
 .sidebar .brand{display:none}
 .menu-close{display:block;flex-shrink:0;align-self:flex-end;margin-bottom:var(--s3);position:sticky;top:var(--safe-top);z-index:1;background:var(--surface)}
 .sidebar #gaAuth{flex-wrap:wrap;white-space:normal;padding:var(--s3) 0 0}
 .main{margin-left:0;padding:var(--s4) var(--s4) calc(48px + var(--safe-bottom));padding-right:max(var(--s4),var(--safe-right));padding-left:max(var(--s4),var(--safe-left));min-width:0}
 #actionToast{left:50%}
 #feedback{left:max(var(--s4),var(--safe-left));right:max(var(--s4),var(--safe-right))}
}
@media(max-width:620px){.page-head{flex-wrap:wrap;row-gap:0;margin-bottom:var(--s4)}.page-head .actions{width:100%;justify-content:space-between}.page-head .actions>*{margin-top:var(--s3)}.metric-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s2)}.form-grid{grid-template-columns:1fr}.metric{padding:var(--s3)}.tabs,.filter-chips{margin-left:calc(var(--s4)*-1);margin-right:calc(var(--s4)*-1);padding-left:var(--s4);padding-right:var(--s4)}.filter-chips{flex-wrap:nowrap;overflow:auto hidden;scrollbar-width:none}.filter-chips button{flex:none}.toolbar input{flex:1 1 100%;max-width:none;min-width:0;width:100%}.toolbar select{flex:1 1 0;min-width:0}.toolbar button{flex:none}.panel,.box{padding:var(--s4)}.quick-group{padding:var(--s4)}#actionToast{left:50%}.drawer{padding:var(--s4)}.settings-table table{white-space:normal}dl{grid-template-columns:minmax(0,1fr) minmax(0,1.4fr)}.app-table{min-width:0}.app-table th:nth-child(2),.app-table td:nth-child(2),.app-table th:nth-child(4),.app-table td:nth-child(4){display:none}.app-table th:nth-child(3){width:104px}.app-table th,.app-table td{padding:var(--s3) var(--s2)}.app-table .icon{display:none}.app-table .component-row td:first-child{padding-left:var(--s4)}.mobile-role{display:block;margin-top:var(--s2)}}
@media(max-width:400px){.drawer-actions{grid-template-columns:1fr}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
@media(forced-colors:active){select:not([multiple]):not([size]){appearance:auto;-webkit-appearance:auto;background-image:none;padding-right:var(--s4)}.switch input{appearance:auto;-webkit-appearance:auto}.switch input:before{display:none}}
/* Adapt fixed surfaces and touch disclosure without changing the information architecture. */
.sidebar,.drawer{height:100vh;height:100dvh;overscroll-behavior-y:contain}
.drawer{padding-top:max(var(--s5),var(--safe-top));padding-right:max(var(--s5),var(--safe-right));padding-bottom:calc(var(--s5) + var(--safe-bottom));padding-left:max(var(--s5),var(--safe-left))}
#closeDetail{position:sticky;top:var(--safe-top);z-index:1;background:var(--surface)}
#feedback{bottom:calc(var(--s5) + var(--safe-bottom));overflow-wrap:anywhere}
#actionToast{bottom:calc(var(--s4) + var(--safe-bottom));max-width:min(440px,calc(100% - var(--side) - 32px - var(--safe-left) - var(--safe-right)))}
[tabindex="-1"]{scroll-margin-block:var(--scroll-clearance)}
@container(max-width:17rem){.metric-grid{grid-template-columns:minmax(0,1fr)}}
@media(pointer:coarse){.quick-item summary,.drawer summary,.shard-more>summary,.shard-notice>summary{min-height:44px;padding-block:var(--s2)}}
@media(max-width:1000px) and (max-height:500px) and (pointer:coarse){.plugin-frame{min-height:240px}}
@media(max-width:620px){.drawer{padding-top:max(var(--s4),var(--safe-top));padding-right:max(var(--s4),var(--safe-right));padding-bottom:calc(var(--s4) + var(--safe-bottom));padding-left:max(var(--s4),var(--safe-left))}}
/* Vetro's glass belongs at the point of control; working surfaces remain solid. */
.page-head>div:first-child{flex:1 1 320px;min-width:0}
.page-head{flex-wrap:wrap}
.section-title{display:flex;align-items:center;gap:var(--s3)}
.section-icon{width:26px;height:26px;flex:none;fill:none;stroke:var(--accent);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
#quickRemoveTitle .section-icon{stroke:var(--muted)}
.sidebar [data-tab]{transition:background var(--vetro-duration-fast),color var(--vetro-duration-fast)}
.sidebar [data-tab][aria-current=page]{background:var(--vetro-gradient-glass),var(--accent-soft)}
.sidebar [data-tab][aria-current=page] svg{color:var(--accent)}
.primary{background-image:var(--vetro-gradient-glass)}
.primary:hover:not(:disabled){background-image:var(--vetro-gradient-glass)}
.inline-confirm .primary,.inline-confirm .primary:hover:not(:disabled){background-image:none}
button:active:not(:disabled){transform:translateY(1px)}
#keyEvent{display:table;max-width:100%;padding:var(--s3) var(--s4);border:1px solid var(--border);border-radius:var(--r);background:var(--bg);font:500 var(--fs-l)/1.5 var(--font-mono);overflow-wrap:anywhere;transition:background var(--vetro-duration-fast),border-color var(--vetro-duration-fast)}
#keyEvent.has-key{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}
#actionToast{display:flex;align-items:center;gap:var(--s3);border-radius:var(--r);background:var(--vetro-glass-fill);backdrop-filter:blur(8px);white-space:normal;overflow-wrap:anywhere}
#actionToast.success:before{content:"";width:14px;height:8px;flex:none;border-left:2px solid var(--ok);border-bottom:2px solid var(--ok);transform:rotate(-45deg)}
#actionToast.warning{background:var(--surface)}
#actionToast.warning:before{content:"!";display:grid;place-items:center;flex:none;width:20px;height:20px;border:1px solid currentColor;border-radius:50%;font-weight:500}
@media(max-width:620px){.section-icon{width:24px;height:24px}}
@media(prefers-reduced-motion:reduce){button:active:not(:disabled){transform:none}}
@media(forced-colors:active){.section-icon{stroke:CanvasText}}
/* Launcher preview: the stage mirrors the native launcher (1920x1080 scaled down); its glass colours are the TV's own. */
.lp{--s:.4;position:relative;width:100%;max-width:960px;aspect-ratio:16/9;overflow:hidden;border-radius:var(--r);border:1px solid var(--border);background:linear-gradient(160deg,rgba(var(--accent-rgb),.2),var(--bg) 60%,var(--surface))}
.lp-stage{position:absolute;left:0;top:0;width:1920px;height:1080px;transform:scale(var(--s));transform-origin:0 0;color:#fff;font-family:var(--font-ui)}
.lp-pill{position:absolute;left:50%;bottom:40px;transform:translateX(-50%);max-width:1808px;height:144px;box-sizing:border-box;padding:0 26px;display:flex;align-items:center;border-radius:40px;background:rgba(36,52,72,.9);border:2px solid rgba(255,255,255,.22)}
.lp-row{display:flex;align-items:center;gap:18px;height:112px}
.lp-tile{position:relative;flex:none;overflow:hidden;background:#222;display:flex;align-items:center;justify-content:center;font-size:36px;color:#cfd6e3;box-shadow:inset 0 0 0 1px rgba(255,255,255,.2)}
.lp-tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.lp-loose{background:linear-gradient(#2c364f,#141b2a)}
.lp-loose img{inset:14%;width:72%;height:72%;object-fit:contain}
.lp-wide:before{content:"";position:absolute;inset:-14px;background:var(--bg) center/cover;filter:blur(14px)}
.lp-wide img{object-fit:contain}
.lp-oval{background:none;box-shadow:none}
.lp-oval img{object-fit:fill}
.lp-oval.lp-missing{font-size:24px;white-space:nowrap;color:#fff;background:rgba(255,255,255,.12);box-shadow:inset 0 0 0 1px rgba(255,255,255,.22)}
.lp-dock{position:absolute;left:50%;bottom:40px;transform:translateX(-50%);display:flex;flex-direction:column;max-width:1808px}.lp-dock .lp-pill{position:relative;left:auto;bottom:auto;transform:none}.lp-band{display:flex;align-items:center;justify-content:space-between;gap:32px;height:46px;margin-top:4px;padding:0 26px;text-shadow:0 2px 6px rgba(0,0,0,.6)}.lp-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:26px;font-weight:600}.lp-hints{display:flex;gap:40px;flex:none;margin-left:auto;font-size:24px;opacity:.9;white-space:nowrap}.lp-hint{display:inline-flex;align-items:center;gap:4px}.lp-hint svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.lp-top{display:flex;align-items:center;justify-content:flex-end;height:46px;margin-bottom:4px;padding:0 26px;text-shadow:0 2px 6px rgba(0,0,0,.6)}.lp-clock{font-size:26px;opacity:.8;white-space:nowrap}.clock-format{margin:var(--s2) 0 0}.row-pos{display:inline-block;min-width:1.6em;color:var(--muted,inherit);font-variant-numeric:tabular-nums}.row-save{justify-content:flex-end;margin-top:var(--s3)}.quick-group.row-edit{grid-template-columns:1fr}
.lp-stack{display:flex;flex-direction:column;gap:8px}
.lp-divider{width:2px;height:72px;background:rgba(255,255,255,.3);margin:0 9px}
.lp-reduced .lp-sel{transform:none}.lp-rise .lp-dock{animation:lpRise 1.1s cubic-bezier(.2,0,0,1) .3s both}@keyframes lpRise{from{transform:translate(-50%,320px);opacity:0}to{transform:translate(-50%,0);opacity:1}}@media (prefers-reduced-motion:reduce){.lp-rise .lp-dock{animation:none}}.tshow-slide .lp{max-width:none}.dock-left .tuner-shots{margin-top:var(--s4)}.lp-sel{transform:translateY(-4px);box-shadow:inset 0 0 0 1px rgba(255,255,255,.2),0 0 0 2px #e4f2ff,0 0 26px 6px var(--glow,rgba(226,237,255,.44))}
.dock-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--s4);align-items:stretch}.dock-layout>.quick-group{display:grid;align-content:center}#uiOverview .dock-layout>.quick-group,.dock-layout>#tunerBody,#osd .dock-layout>.quick-group{align-content:start}.dock-left{display:grid;gap:var(--s3);align-content:start;align-self:start}.dock-layout>.quick-group>.quick-item:first-child{padding-top:0}.dock-layout>.quick-group>.quick-item:last-child{padding-bottom:0}.dock-left h3{margin:0}.dock-left .section-note{margin:0}.dock-left .lp{max-width:none}.lp-scene{position:absolute;left:0;top:0;width:1920px;height:1080px;background:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1920 1080' preserveAspectRatio='xMidYMid slice'><defs><linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='%23101c3f'/><stop offset='.45' stop-color='%23553b73'/><stop offset='.72' stop-color='%23d9707a'/><stop offset='1' stop-color='%23f6b26b'/></linearGradient><radialGradient id='g' cx='.5' cy='.5' r='.5'><stop offset='0' stop-color='%23fff2cf' stop-opacity='.95'/><stop offset='.35' stop-color='%23ffc58a' stop-opacity='.5'/><stop offset='1' stop-color='%23ffc58a' stop-opacity='0'/></radialGradient><linearGradient id='w' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='%23f0a26c'/><stop offset='1' stop-color='%231a2547'/></linearGradient></defs><rect width='1920' height='1080' fill='url(%23s)'/><circle cx='1330' cy='640' r='420' fill='url(%23g)'/><circle cx='1330' cy='640' r='64' fill='%23fff0c9'/><path d='M0 690 220 520 420 640 640 470 880 650 1080 560 1290 690 1500 540 1740 660 1920 590V760H0z' fill='%2342375f'/><path d='M0 760 180 640 400 740 640 620 900 760 1160 650 1420 770 1680 670 1920 740V800H0z' fill='%2326274a'/><rect y='780' width='1920' height='300' fill='url(%23w)'/><rect x='1250' y='790' width='160' height='6' rx='3' fill='%23ffe3b3' opacity='.7'/><rect x='1280' y='820' width='100' height='5' rx='2' fill='%23ffe3b3' opacity='.45'/><rect x='1300' y='850' width='60' height='4' rx='2' fill='%23ffe3b3' opacity='.3'/><path d='M0 900 0 1080H1920V920C1700 880 1500 930 1250 900 900 860 600 930 0 900z' fill='%230d1530' opacity='.55'/></svg>") center/cover}.lp-bug{position:absolute;left:64px;top:48px;display:flex;align-items:center;gap:14px;height:56px;padding:0 24px;border-radius:28px;background:rgba(10,14,26,.5);font-size:26px;letter-spacing:.02em;text-shadow:0 2px 6px rgba(0,0,0,.5)}.lp-bug i{width:14px;height:14px;border-radius:50%;background:#ff5a5a}.lp-bug b{font-weight:600}.lp-bug span{opacity:.75}.shard-links{display:flex;flex-wrap:wrap;gap:var(--s4)}.shard-links a{display:inline-flex;align-items:center;min-height:var(--vetro-control-height);font-size:var(--fs-s);text-decoration:none}.shard-links a:hover{text-decoration:underline}.shard-notice{margin-top:var(--s1);font-size:var(--fs-s)}.shard-notice>summary{cursor:pointer;color:var(--accent);width:max-content;max-width:100%}.shard-notice>p{margin-top:var(--s2);color:var(--muted);line-height:1.6;max-width:var(--vetro-prose-measure)}.shard-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s2) var(--s3)}.shard-card-head h2{display:flex;align-items:center;gap:var(--s2)}.panel>.shard-card-head+.section-note{margin-top:var(--s1)}#pluginsBody .panel>.shard-list{margin-top:var(--s3)}.shard-list{display:grid;grid-template-columns:minmax(0,1fr);column-gap:var(--s5)}.shard-list>.quick-item{padding:var(--s3) 0;border-top:1px solid var(--border)}.shard-list>.quick-item:last-child{padding-bottom:0}.shard-list .quick-item p{margin:2px 0 0}.shard-list .quick-item .quick-state{margin-top:var(--s2)}.shard-list h3 small{margin-left:var(--s1);color:var(--muted);font-size:var(--fs-s);font-weight:400}.shard-list .quick-actions,.shard-list>.quick-item>.quick-state{margin-top:0}.shard-control{align-self:start}.link-button{min-height:0;padding:0;border:0;border-radius:0;background:none;color:var(--accent);font:inherit;text-decoration:underline;text-underline-offset:.18em}.link-button:hover:not(:disabled){background:none;color:var(--text)}.tab-pair{display:grid;gap:var(--s1);margin:0 0 var(--s3);color:var(--muted);font-size:var(--fs-s);line-height:1.6}.tab-pair p{margin:0}.tab-pair strong{color:var(--text);font-weight:500}.uninstall-app{display:flex;align-items:flex-start;gap:var(--s3);min-width:0}.uninstall-app>div{min-width:0}.uninstall-app h3 small{margin-left:var(--s1);color:var(--muted);font-size:var(--fs-s);font-weight:400}#quickUninstall .uninstall-list{align-items:start}#quickUninstall .quick-item>button{align-self:start}.uninstall-busy{align-self:center;color:var(--muted);font-size:var(--fs-s)}.shard-row-actions{display:flex;flex-wrap:wrap;align-items:center;gap:0 var(--s2);margin-top:var(--s2)}.shard-row-actions>.text-button,.shard-card-head .text-button{margin-block:calc(var(--s3)*-1)}.text-button{min-height:var(--vetro-control-height);padding:0 var(--s2);border:0;background:transparent;color:var(--accent);font-size:var(--fs-s)}.text-button:hover:not(:disabled){background:transparent;text-decoration:underline}#plugins .shard-row-actions>.text-button:first-child{margin-left:calc(var(--s2)*-1)}.shard-card-head .text-button{margin-left:0;margin-right:calc(var(--s2)*-1)}.alert-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s2) var(--s4);padding:var(--s2) var(--s2) var(--s2) var(--s4);border:1px solid var(--warn-line);border-radius:var(--r);background:var(--warn-soft);color:var(--warn);font-size:var(--fs-s);line-height:1.6}.alert-row>p{flex:1 1 auto;min-width:0;max-width:var(--vetro-prose-measure);margin:0}.alert-row>button:not(.primary){border-color:var(--warn-line);background:transparent;color:var(--warn)}.alert-row>button:not(.primary):hover:not(:disabled){background:var(--warn-soft)}.quick-item p.row-error{color:var(--warn)}.shard-more>summary{cursor:pointer;width:max-content;max-width:100%;color:var(--muted);font-size:var(--fs-s)}.shard-more>summary:hover{color:var(--text)}.shard-more>.panel{margin-top:var(--s2)}.shard-more .panel>.quick-item:first-child{padding-top:0}.shard-more .panel>.quick-actions{padding-top:var(--s3);border-top:1px solid var(--border)}
/* Launcher > Row: the row as the TV draws it (a dark band, the tiles, the pinned pills), the selected tile's panel beside the bar's settings. */.row-status{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s2) var(--s3)}.row-status p{margin:0}.rs{display:grid;grid-template-columns:minmax(0,max-content);justify-content:center;gap:var(--s1);padding:var(--s4);border:1px solid var(--border);border-radius:var(--r);background:var(--bg);color:#f5f8ff;min-width:0}.rs-top{min-height:1.4em;padding:0 18px;text-align:right;font-size:18px;opacity:.9;font-variant-numeric:tabular-nums}.rs-bar{display:flex;align-items:center;gap:12px;width:max-content;max-width:100%;padding:16px 18px;border-radius:28px;background:rgba(36,52,72,.9);box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.22);overflow-x:auto;scrollbar-width:none;box-sizing:border-box}.rs-bar::-webkit-scrollbar{display:none}.rs-row{display:flex;align-items:center;gap:12px;margin:0;padding:2px;list-style:none}.rs-row li{flex:none}.rs-tile{display:flex;align-items:center;justify-content:center;width:64px;height:64px;min-height:0;padding:0;border-radius:12px;border:2px solid transparent;background:transparent;color:inherit;overflow:hidden}.rs-tile .tile-pic{width:100%;height:100%;border:0;border-radius:10px;font-size:24px}.rs-tile:hover:not(:disabled){background:transparent;border-color:rgba(228,242,255,.45)}.rs-tile.is-sel{border-color:#e4f2ff;box-shadow:0 0 14px rgba(228,242,255,.44)}.rs-row{-webkit-user-select:none;user-select:none}.rs-row li{position:relative}.rs-tile img{pointer-events:none;-webkit-user-drag:none;-webkit-touch-callout:none}.rs-drag{cursor:grab;-webkit-touch-callout:none}.rs-tile.is-grabbed{transform:scale(1.08)}.rs-tile.is-dragging{position:relative;z-index:2;cursor:grabbing;box-shadow:0 10px 28px rgba(0,0,0,.55);opacity:.92}.rs-row li.drop-before::before,.rs-row li.drop-after::after{content:"";position:absolute;top:2px;bottom:2px;width:3px;border-radius:2px;background:#fff}.rs-row li.drop-before::before{left:-7px}.rs-row li.drop-after::after{right:-7px}.rs-sep{flex:none;width:1px;height:50px;margin:0 7px;background:rgba(255,255,255,.3)}.rs-pills{display:grid;gap:6px;flex:none}.rs-pills span{display:flex;align-items:center;justify-content:center;gap:6px;height:33px;padding:0 18px;border:1px solid rgba(255,255,255,.75);border-radius:999px;font-size:15px;font-weight:600;white-space:nowrap}.rs-pills svg,.rs-hints svg{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.rs-band{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 28px;min-height:1.6em;padding:0 18px}.rs-band>span:first-child{min-width:0;font-size:18px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rs-band>span:first-child:not(:empty){flex:1 1 5em}.rs-hints{display:flex;align-items:center;flex-wrap:wrap;gap:4px 28px;margin-left:auto;font-size:15px;opacity:.9;white-space:nowrap}.rs-hints span{display:inline-flex;align-items:center;gap:4px}@media(max-width:620px){.row-editor{padding:var(--s3)}.rs{padding:var(--s2)}.rs-bar{padding:10px 12px;border-radius:22px}.rs-row,.rs-bar{gap:8px}.rs-tile{width:52px;height:52px}.rs-sep{height:40px;margin:0 4px}.rs-top,.rs-band{padding:0 12px}.rs-band,.rs-hints{column-gap:12px}}.row-editor{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--s3)}.panel.row-editor>*+*{margin-top:0}.row-tools,.row-feedback,.row-position{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap}.row-tools{justify-content:space-between}.row-tools>button{padding:8px}.row-position{font-variant-numeric:tabular-nums;font-size:var(--fs-s)}.row-position span{min-width:4em;text-align:center}.row-position button{width:44px;padding:0;font-size:20px}.row-feedback{min-height:44px}.row-feedback .section-note{margin:0;flex:1;overflow-wrap:anywhere;line-height:1.35}#rowAnnouncement{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}.row-cols{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--s4);align-items:start}@media(min-width:1100px){.row-cols{grid-template-columns:minmax(0,3fr) minmax(0,2fr)}.row-cols-one{grid-template-columns:minmax(0,1fr)}}.tp{display:grid;gap:var(--s2);align-content:start;min-width:0}.panel.tp>*+*,.panel.row-status>*+*{margin-top:0}.tp h4{font-size:var(--fs-s);font-weight:500;color:var(--text)}.panel.tp>h4{margin-top:var(--s4)}.panel.tp>h4+*{margin-top:calc(var(--s1)*-1)}.tp-head h3{font-size:var(--fs-l)}.tp-foot{display:grid;gap:var(--s2);justify-items:start;margin-top:var(--s3);padding-top:var(--s3);border-top:1px solid var(--border)}.row-status-note{color:var(--muted);font-size:var(--fs-s)}.row-editor>[role=status]:empty{margin-top:calc(var(--s3)*-1)}#dock .quick-item>div:only-child{grid-column:1/-1}.ap-item .switch{flex:none}.ap-item .switch>span{min-width:3.5em}.file-button{position:relative}.file-button input[type=file]{position:absolute;inset:0;width:100%;max-width:none;height:100%;opacity:0;cursor:pointer}.file-button span{display:inline-flex;align-items:center;min-height:var(--vetro-control-height);padding:0 var(--s4);border:1px solid var(--vetro-control-border);border-radius:var(--r);background:var(--raised);color:var(--text);font-size:var(--fs-m)}.file-button:hover span{border-color:var(--text)}.file-button:focus-within span{outline:var(--vetro-focus-width) solid var(--vetro-focus);outline-offset:var(--vetro-focus-offset)}.file-button input:disabled+span{opacity:.5;cursor:not-allowed}@media(pointer:fine){.tabs.subtabs button,.ap-tools .segmented button,.tp .segmented button,.clock-format button,.home-choice button{min-height:34px;padding-block:0}}@media(max-width:620px){.home-choice{display:grid;grid-template-columns:minmax(0,1fr);width:100%}}.tp-head{display:flex;align-items:center;gap:var(--s3)}.tp-head>div{flex:1 1 auto;min-width:0}.tp-head h3{margin:0;overflow-wrap:anywhere}.tp-head>button{flex:none;white-space:nowrap}.tp-head .section-note{margin:2px 0 0}.tp-field{flex-wrap:wrap;align-items:center;gap:var(--s2)}.tp-field input{flex:1 1 200px;min-width:0}.ap-tools{flex-wrap:wrap;align-items:center;gap:var(--s2);margin-top:var(--s2)}.ap-tools .segmented,.tp .segmented{margin:0}.ap-search{flex:1 1 200px;min-width:0}.ap-list{display:grid;margin-top:var(--s2)}.ap-item{display:flex;align-items:center;gap:var(--s3);padding:var(--s2) 0;border-top:1px solid var(--border)}.ap-item[hidden]{display:none}.ap-item .tile-pic{flex:none;width:40px;height:40px;font-size:18px}.ap-name{display:grid;flex:1 1 auto;min-width:0;overflow-wrap:anywhere}.ap-name small{color:var(--muted);font-size:var(--fs-s)}.ap-item .quick-actions{flex:none;margin:0}.home-choice{margin:var(--s2) 0}
.tile-item{grid-template-columns:auto minmax(0,1fr)}img.tile-pic{background:var(--raised)}.icon-lib{display:grid;gap:var(--s2);margin:var(--s2) 0;padding:var(--s3);border:1px solid var(--border);border-radius:var(--r);background:var(--raised);max-height:28rem;overflow:auto;overscroll-behavior:contain}.icon-lib-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s2)}.icon-lib-head p{margin:0}.icon-lib-packs{align-items:center;gap:var(--s3);flex-wrap:nowrap}.icon-lib-packs>span{font-size:var(--fs-s);color:var(--muted)}.icon-lib-packs select{flex:1 1 auto;min-width:0}.quick-item .icon-lib-packs{margin-top:var(--s3)}.pack-plan{list-style:none;margin:var(--s3) 0 0;padding:0;display:grid;gap:var(--s2)}.pack-plan label{display:flex;align-items:center;gap:var(--s3);padding:var(--s2) var(--s3);border:1px solid var(--border);border-radius:var(--r);background:var(--raised);cursor:pointer}.pack-plan input{flex:none;margin:0}.pack-plan .tile-pic{width:40px;height:40px;font-size:18px;flex:none}.pack-plan img.pack-new{padding:6px;box-sizing:border-box;background:rgba(36,52,72,.92)}.pack-arrow{color:var(--muted);flex:none}.pack-name{display:grid;min-width:0;overflow-wrap:anywhere}.pack-name small{color:var(--muted);font-size:var(--fs-s)}.icon-lib h4{margin:var(--s2) 0 0;font-size:var(--fs-s);color:var(--muted);font-weight:500}.icon-lib-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:var(--s2)}.icon-lib-pick{display:grid;grid-template-rows:auto 2.6em;justify-items:center;align-content:start;gap:var(--s2);min-height:0;padding:var(--s2);border-color:transparent;background:none;border-radius:var(--r);font-size:var(--fs-s);line-height:1.3;text-align:center}.icon-lib-pick:hover:not(:disabled){border-color:var(--border);background:var(--surface)}.icon-lib-pick img{width:56px;height:56px;padding:8px;box-sizing:content-box;border-radius:16px;background:rgba(36,52,72,.92)}.tile-pic{width:64px;height:64px;border-radius:22%;object-fit:cover;background:var(--raised);border:1px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:600;color:var(--muted)}.tile-action{flex-wrap:wrap;align-items:center;gap:var(--s2);margin-top:var(--s2)}.tile-editor h3{margin-top:var(--s4)}.tile-action select,.tile-action input{min-width:0;flex:1 1 180px}@supports(grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr))){.shard-list{grid-template-columns:repeat(auto-fit,minmax(min(100%,calc(var(--vetro-column-min) + var(--vetro-space-12))),1fr))}}
@supports(grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr))){#quickPanel-general,.dock-layout{grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--vetro-column-min)),1fr))}}

/* Settings and controls: the tab row sits above the section buttons */
#settingsGroups{margin-bottom:var(--s3)}
.diag-body .notice{max-width:72ch}
/* About Vetro */
.about{width:min(580px,calc(100% - 2*var(--s4)));max-height:calc(100vh - 2*var(--s5));padding:0;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);overflow:auto}
.about::backdrop{background:var(--overlay)}
.about-body{padding:var(--s5);display:grid;gap:var(--s4)}
.about-top{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s3)}
.about-brand{display:flex;align-items:center;gap:var(--s3)}.about-brand img{width:44px;height:44px;border-radius:22%}
.about-brand h2{margin:0;font-size:var(--fs-xl);font-weight:500}.about-brand small{display:block;color:var(--muted)}
.about-lead{margin:0;color:var(--muted);line-height:1.5}.about-lead strong{color:var(--text);font-weight:500}
.about-maker{display:flex;align-items:center;gap:var(--s4);padding:var(--s4);border:1px solid var(--border);border-radius:12px;background:var(--raised)}
.about-photo{width:88px;height:88px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid var(--border)}
.about-maker h3{margin:0 0 var(--s1);font-size:var(--fs-l)}.about-maker p{margin:0;color:var(--muted);line-height:1.45}
.about-list{margin:0;padding:0;list-style:none;display:grid;gap:var(--s3)}.about-list li{display:grid;gap:2px;line-height:1.45}.about-list strong{font-weight:500}.about-list span{color:var(--muted)}
.about-links{display:flex;flex-wrap:wrap;gap:var(--s2)}
.about-links a{display:inline-flex;align-items:center;justify-content:center;min-height:var(--vetro-control-height);padding:0 var(--s4);border:1px solid var(--border);border-radius:var(--r);background:var(--raised);color:var(--text);text-decoration:none}
.about-links a:hover{background:var(--border)}.about-links a.primary{background:var(--vetro-action);border-color:var(--vetro-action)}.about-links a.primary:hover{background:var(--vetro-action-hover)}
.about-fine{margin:0;color:var(--muted);font-size:var(--fs-s);line-height:1.5}.about-fine a{color:var(--accent)}
@media(max-width:620px){.about-maker{flex-direction:column;align-items:flex-start}}
/* Density. A setting row is tighter; a group of settings that is wide enough runs in two columns (one where min() is missing);
   the previews sit beside their settings, with the notes in the shorter column. */
.quick-item{padding:var(--s3) 0}
.quick-group>.quick-item:first-child{padding-top:0;border-top:0}
.quick-group>.quick-item:last-child{padding-bottom:0}
/* A group that ends on settings: every row keeps its 12 px under it and the card adds 4, so a two-column group's last row ends 16 px from the edge in both columns. */
.quick-group:not(.dock-layout>.quick-group):has(>.quick-item:last-child){padding-bottom:calc(var(--s4) - var(--s3))}
.quick-group:not(.dock-layout>.quick-group):has(>.quick-item:last-child)>.quick-item:last-child{padding-bottom:var(--s3)}
.quick-group>.section-title+.section-note,.quick-group>h2+.section-note{margin-top:var(--s1)}
#dockCards .dock-layout>.quick-group{align-content:start}
#dockCards>*+*{margin-top:var(--s4)}
.card-order{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,8.5rem),1fr));gap:var(--s2);margin-top:var(--s2)}
.card-slot{display:flex;align-items:center;gap:var(--s2);justify-content:flex-start;min-width:0;padding:var(--s2) var(--s3);text-align:left;cursor:grab;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;transition:border-color var(--vetro-duration-fast),background var(--vetro-duration-fast)}
.card-slot:active:not(:disabled){cursor:grabbing}
.card-slot b{flex:none;color:var(--muted);font-weight:500;font-variant-numeric:tabular-nums}
.card-slot span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card-slot svg{width:16px;height:16px;flex:none;color:var(--muted)}
.card-slot[aria-pressed=true]{border-color:var(--accent);background:var(--accent-soft);color:var(--text)}
.card-slot[aria-pressed=true] b,.card-slot[aria-pressed=true] svg{color:var(--accent)}
.card-slot.is-dragging{opacity:.45}
.card-slot.is-grabbed{position:relative;z-index:2;pointer-events:none;border-color:var(--accent);background:var(--accent-soft);box-shadow:0 6px 18px rgba(0,0,0,.35)}
.card-slot.is-over{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.ui-side{align-content:start}
.ui-parts{display:grid;gap:var(--s4);align-content:start}.ui-parts>.quick-group{margin:0}
.ui-side>.quick-group{margin:0}
@supports(grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr))){
 .quick-group{display:grid;align-content:start;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--vetro-column-min)),1fr));column-gap:var(--s5)}
 .quick-group>:not(.quick-item),.quick-group>.quick-item:only-of-type{grid-column:1/-1}
 #quickPanel-developer{grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--vetro-column-min)),1fr))}
 #quickMemory,#quickApps,#quickUninstall>.uninstall-list,#quickTracking,#quickVoice{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--vetro-column-min)),1fr));column-gap:var(--s5)}
 #quickMemory>.quick-item,#quickApps>.quick-item,#quickUninstall .uninstall-list>.quick-item,#quickTracking>.quick-item,#quickVoice>.quick-item{border-top:1px solid var(--border);padding-top:var(--s3)}
 #quickMemory>.quick-item:last-child,#quickApps>.quick-item:last-child,#quickUninstall .uninstall-list>.quick-item:last-child,#quickTracking>.quick-item:last-child,#quickVoice>.quick-item:last-child{padding-bottom:var(--s3)}
 #dnsCandidates{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--vetro-column-min)),1fr));column-gap:var(--s5);max-width:none}
 .quick-group>h2{margin-bottom:var(--s3)}.quick-group>h2+*{margin-top:0}.quick-group>h2+.section-note{margin-top:calc(var(--s1) - var(--s3))}
 .quick-group>.quick-item+.quick-item,.quick-group>.section-note+.quick-item,.quick-group>h2+.quick-item{border-top:1px solid var(--border)}
}
#uiOverview,#osd{container-type:inline-size}
@container (min-width:53rem){
 .ui-overview{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
 .ui-overview>.dock-left{grid-column:1;grid-row:1}.ui-overview>#uiParts{grid-column:2;grid-row:1/span 2}.ui-overview>#uiRel{grid-column:1;grid-row:2}
 .ui-osd{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
 .ui-osd>.dock-left{grid-column:1;grid-row:1/span 2}.ui-osd>#osdParts{grid-column:2;grid-row:1}.ui-osd>#osdNeeds{grid-column:2;grid-row:2}
}
${tunerPage.css}</style></head><body>
<header class="topbar"><span class="brand-mini"><img src="/icon.png" alt="" width="32" height="32">vetro</span><button type="button" id="menuBtn" class="menu-btn" aria-expanded="false" aria-controls="sidebar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>Menu</button></header><div class="scrim" id="scrim"></div>
<aside class="sidebar" id="sidebar"><div class="brand"><img src="/icon.png" alt="" width="44" height="44"><span>vetro<small id="connection" hidden></small></span></div><button type="button" id="closeMenu" class="menu-close">Close menu ×</button><nav aria-label="Main"><button data-tab="quick" aria-current="page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>Quick settings</button><button data-tab="vetroui" aria-current="false" title="Vetro UI · Launcher, live TV, on-screen displays"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><rect x="6.5" y="11.5" width="11" height="2.5" rx="1.25"/><path d="M8 20h8M12 16v4"/></svg>Vetro UI<span class="chip nav-count">Preview</span></button><button data-tab="plugins" aria-current="false" title="Vetro Shards · Plugin system"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h9l-4 7-6-2 1-5ZM16 3h5v15l-9-7 4-8ZM3 12l6 3 8 6H3v-9Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>Vetro Shards</button><button data-tab="remote" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="3"/><circle cx="12" cy="8" r="2"/><path d="M10 15h4M10 18h4"/></svg>Remapper</button></nav><div class="nav-label">TV</div><nav aria-label="TV"><button data-tab="apps" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>Apps and processes</button><button data-tab="dashboard" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 18a8.5 8.5 0 1 1 15 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14" r="1.2"/></svg>Resource monitor</button><button data-tab="tvsettings" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="9" cy="18" r="2"/></svg>Settings and controls</button></nav><div class="nav-label">Connections</div><nav aria-label="Connections"><button data-tab="dns" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/></svg>DNS blocking</button><button data-tab="mqtt" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M9.5 15.5c1.3-1.6 3.7-1.6 5 0M7.5 13c2.5-2.6 6.5-2.6 9 0"/><circle cx="12" cy="17.6" r=".8"/></svg>Home Assistant</button></nav><div class="side-low"><button type="button" data-tab="actions" class="quiet" aria-current="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.8v4.7h4.7M12 7.5V12l3 2"/></svg>Session history<span id="actionsCount" class="chip nav-count" hidden></span></button><button type="button" id="aboutBtn" class="about-btn" aria-haspopup="dialog"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6v.01"/></svg>About Vetro</button></div><footer><div class="lang-row"><span id="langLabel">Language</span><div class="segmented lang-pick" id="langPick" role="group" aria-labelledby="langLabel"><button type="button" data-lang="en" lang="en" title="English" aria-pressed="false">EN</button><button type="button" data-lang="es" lang="es" title="Español" aria-pressed="false">ES</button><button type="button" data-lang="cs" lang="cs" title="Čeština" aria-pressed="false">CS</button></div></div><span id="appVersion"></span></footer></aside>
<main class="main"><div class="page"><header class="page-head"><div><h1 id="pageHeading" tabindex="-1"><span id="pageTitle">Quick settings</span><span id="pageTag" class="state-chip" hidden>Experimental · some parts may not work on your TV</span></h1><p id="pageSubtitle">Privacy, background services and maintenance.</p><details id="shardNotice" class="shard-notice" data-plugin-warning hidden><summary>Full notice</summary><p id="shardNoticeText"></p></details></div><div class="actions"><span id="shardLinks" class="shard-links" hidden><a href="https://github.com/andrearicci93/vetro-plugins" target="_blank" rel="noopener noreferrer">Repository ↗</a><a href="https://github.com/andrearicci93/vetro/blob/main/app/docs/plugins.md" target="_blank" rel="noopener noreferrer">Guide ↗</a></span><span id="sampleStatus" class="live" hidden>Live updates off</span><button id="liveToggle" hidden>Start live · 2 min</button></div></header>
<section id="rootNote" class="panel root-note" aria-live="polite" hidden><h2 id="rootNoteTitle"></h2><p id="rootNoteText"></p><div id="rootNoteSteps"></div></section>
<div id="debloatModes" class="segmented" role="group" aria-label="Apps and processes views" hidden><button data-mode="apps" aria-pressed="true">Apps</button><button data-mode="processes" aria-pressed="false">Processes</button><button data-mode="startup" aria-pressed="false">Startup</button></div>
<section id="quick"><div id="factoryTestBanner" class="inline-confirm" role="status" hidden></div><div id="quickTabs" class="tabs" role="tablist" aria-label="Quick settings"><button type="button" role="tab" id="qtab-general" data-quick-tab="general" aria-controls="quickPanel-general" aria-selected="true" tabindex="0">General</button><button type="button" role="tab" id="qtab-privacy" data-quick-tab="privacy" aria-controls="quickPanel-privacy" aria-selected="false" tabindex="-1">Privacy and ads</button><button type="button" role="tab" id="qtab-voice" data-quick-tab="voice" aria-controls="quickPanel-voice" aria-selected="false" tabindex="-1">Voice</button><button type="button" role="tab" id="qtab-memory" data-quick-tab="memory" aria-controls="quickPanel-memory" aria-selected="false" tabindex="-1">Disable</button><button type="button" role="tab" id="qtab-uninstall" data-quick-tab="uninstall" aria-controls="quickPanel-uninstall" aria-selected="false" tabindex="-1">Uninstall</button><button type="button" role="tab" id="qtab-experimental" data-quick-tab="experimental" aria-controls="quickPanel-experimental" aria-selected="false" tabindex="-1">Experimental</button><button type="button" role="tab" id="qtab-developer" data-quick-tab="developer" aria-controls="quickPanel-developer" aria-selected="false" tabindex="-1">Developer settings</button></div>
<div id="quickPanel-general" class="stack" role="tabpanel" aria-labelledby="qtab-general"><div class="panel"><h2 class="section-title">${sectionIcon('update')}Vetro updates</h2><p id="updateVersion" class="notice">Reading…</p><p class="notice">Vetro installs signed updates from GitHub and restores the previous version if startup fails. For Samsung firmware, see Essential settings.</p><p class="notice">Vetro waits up to four minutes for the new version to confirm startup. Keep the TV on while it checks.</p><div class="row"><button id="checkUpdate" disabled>Check for update</button><button id="applyUpdate" class="primary" hidden>Update</button><button id="rollbackUpdate" hidden>Go back to the previous version</button></div><p id="updateStatus" class="notice" role="status" aria-live="polite"></p></div><section class="quick-group" aria-labelledby="quickStorageTitle"><h2 class="section-title" id="quickStorageTitle">${sectionIcon('storage')}Storage</h2><div id="quickStorage"><p class="section-note">Reading the TV…</p></div></section><p class="section-note general-wide">Find Extra performance mode and Quick boot in <button type="button" class="link-button" data-quick-goto="experimental">Experimental</button>.</p><section class="quick-group general-wide" aria-labelledby="quickControlTitle"><h2 class="section-title" id="quickControlTitle">${sectionIcon('firmware')}Essential settings</h2><p class="section-note">Manage Samsung firmware, automatic app delivery and developer access to the TV.</p><div id="quickControl"><p class="section-note">Reading the TV…</p></div><div id="quickSdb"></div><div id="quickReboot"></div></section><section class="quick-group general-wide" aria-labelledby="quickBackupTitle"><h2 class="section-title" id="quickBackupTitle">${sectionIcon('storage')}Settings file</h2><div id="quickBackup"></div></section><div class="zone-split general-wide"><p><strong>Recovery</strong> · put back what Vetro changed, or remove Vetro.</p></div><section class="quick-group general-wide" aria-labelledby="quickRestoreTitle"><h2 class="section-title" id="quickRestoreTitle">${sectionIcon('restore')}Restore the TV</h2><div id="quickRestore"></div></section><section class="quick-group general-wide" aria-labelledby="quickRemoveTitle"><h2 class="section-title" id="quickRemoveTitle">${sectionIcon('remove')}Remove Vetro</h2><div id="quickRemove"></div></section></div>
<div id="quickPanel-privacy" class="stack" role="tabpanel" aria-labelledby="qtab-privacy" hidden><section class="quick-group" aria-labelledby="quickTrackingTitle"><h2 class="section-title" id="quickTrackingTitle">${sectionIcon('privacy')}Advertising and tracking</h2><div id="quickTracking"></div></section></div>
<div id="quickPanel-voice" class="stack" role="tabpanel" aria-labelledby="qtab-voice" hidden><section class="quick-group" aria-labelledby="quickVoiceTitle"><h2 class="section-title" id="quickVoiceTitle">${sectionIcon('voice')}Voice assistants</h2><p class="quick-callout">Disabling one also turns off the remote’s microphone button and voice control.</p><div id="quickVoice"></div></section></div>
<div id="quickPanel-memory" class="stack" role="tabpanel" aria-labelledby="qtab-memory" hidden><section class="quick-group" aria-labelledby="quickMemoryTitle"><h2 class="section-title" id="quickMemoryTitle">${sectionIcon('disable')}Disable what you don’t use</h2><p class="section-note">Each switch stops something that starts by itself.</p><div id="quickMemory"><p class="section-note">Reading the TV…</p></div></section><section id="quickAppsGroup" class="quick-group" aria-labelledby="quickAppsTitle" hidden><h2 class="section-title" id="quickAppsTitle">${sectionIcon('disable')}Apps you don’t use</h2><p class="section-note">A disabled app cannot start, from its tile or its button on the remote.</p>${quickPair('memory')}<div id="quickApps"></div></section></div>
<div id="quickPanel-uninstall" class="stack" role="tabpanel" aria-labelledby="qtab-uninstall" hidden><section class="quick-group" aria-labelledby="quickUninstallTitle"><h2 class="section-title" id="quickUninstallTitle">${sectionIcon('remove')}Uninstall apps that came with the TV</h2><p class="section-note">Deletes the app and frees its space. To get it back, install it again from Samsung’s Apps, where it is offered.</p>${quickPair('uninstall')}<div id="quickUninstall"><p class="section-note">Reading the TV…</p></div></section><section class="quick-group" aria-labelledby="quickKeepTitle"><h2 class="section-title" id="quickKeepTitle">${sectionIcon('disable')}Removed apps</h2><div id="quickKeep"><p class="section-note">Reading the TV…</p></div></section></div>
<div id="quickPanel-experimental" class="stack" role="tabpanel" aria-labelledby="qtab-experimental" hidden><section class="quick-group" aria-labelledby="quickExperimentalTitle"><h2 class="section-title" id="quickExperimentalTitle">${sectionIcon('experimental')}Experimental</h2><p class="section-note">New settings, and settings that may not work on every TV. Each one turns off here.</p><div id="quickExperimental"><p class="section-note">Reading the TV…</p></div></section></div><div id="quickPanel-developer" class="stack" role="tabpanel" aria-labelledby="qtab-developer" hidden><section class="quick-group" aria-labelledby="quickPairingTitle"><h2 class="section-title" id="quickPairingTitle">${sectionIcon('access')}Pairing</h2><div id="quickPairing"></div></section><section class="quick-group" aria-labelledby="quickNoticeTitle"><h2 class="section-title" id="quickNoticeTitle">${sectionIcon('update')}Update notices</h2><p class="notice">This browser checks GitHub for Vetro and Shard updates on opening and every six hours. You install updates manually.</p><label class="switch"><input type="checkbox" role="switch" id="autoUpdateCheck"><span>Look for updates when this page opens</span></label><p id="autoUpdateNote" class="notice" role="status" aria-live="polite"></p></section><section class="quick-group" aria-labelledby="quickDiagTitle"><h2 class="section-title" id="quickDiagTitle">${sectionIcon('update')}Diagnostic report</h2><div class="diag-body"><p class="notice">The standard report lists the TV model, firmware, apps, startup flags and resource use. It skips the firmware key read and filters personal details. Review it before sharing.</p><label class="switch"><input type="checkbox" role="switch" id="diagComponents"><span>Include unrecognised components</span></label><p class="notice">Adds their description, permissions and startup details, without paths, addresses or file contents. Up to a minute on a slow TV.</p><p class="notice">For private support only. These three options reset after each download attempt.</p><label class="switch"><input type="checkbox" role="switch" autocomplete="off" id="diagKeyHash"><span>Include firmware key hash</span></label><p class="notice">Reads the firmware key to add a fingerprint that can link reports. The fingerprint is visible in the standard JSON file.</p><label class="switch"><input type="checkbox" role="switch" autocomplete="off" id="diagKeyRaw"><span>Include the raw firmware key</span></label><p class="notice">Adds sensitive key data to a file encrypted on the TV for the developer. Keep this file private.</p><label class="switch"><input type="checkbox" role="switch" autocomplete="off" id="diagFull"><span>Full report</span></label><p class="notice">May include raw logs, serial numbers and network addresses. Typed keys stay masked. The TV encrypts this file for the developer. Firmware key data requires a separate selection above.</p><div class="row"><button id="downloadDiagnostics" class="primary">Download report</button></div><p id="diagnosticStatus" class="notice" role="status" aria-live="polite">Nothing is uploaded.</p></div></section></div></section>
<section id="dashboard" hidden><div class="metric-grid">
<div class="metric"><div class="label">CPU</div><div id="cpuValue" class="value">—</div><small id="cpuMeta">Start live updates to sample the TV</small></div>
<div class="metric"><div class="label">Available RAM</div><div id="ramValue" class="value">—</div><small id="ramMeta">—</small></div>
<div class="metric"><div class="label">Free storage</div><div id="diskValue" class="value">—</div><small id="diskMeta">App partition</small></div>
<div class="metric"><div class="label">Network · down / up</div><div id="networkValue" class="value long">—</div><small id="networkMeta">—</small></div></div>
<div class="chart-grid charts"><div class="panel"><div class="panel-head"><h2>CPU usage</h2><small>%</small></div><div id="cpuChart"></div><div class="chart-label"><span>Last 100 samples</span><span>Now</span></div></div><div class="panel"><div class="panel-head"><h2>Available RAM</h2><small>MiB</small></div><div id="ramChart"></div><div class="chart-label"><span>Last 100 samples</span><span>Now</span></div></div></div>
<div class="chart-grid"><div class="panel"><div class="panel-head"><h2>CPU by core</h2><small id="uptime">—</small></div><div id="cores"></div><div class="table-note"><span id="loadValue">Load: —</span><span id="temperature">Temperature unavailable</span></div></div><div class="panel"><div class="panel-head"><h2>Compressed memory</h2><small>Zram</small></div><dl class="plain"><dt>Logical data</dt><dd id="zramLogical">—</dd><dt>RAM used</dt><dd id="zramPhysical">—</dd><dt>Available swap</dt><dd id="swapFree">—</dd></dl><p class="notice">Logical size is larger than the RAM it occupies.</p></div></div>
<div class="panel"><div class="panel-head"><h2>Processes</h2><button data-open="processes">Apps and processes →</button></div><div id="topProcesses" role="region" aria-label="Top processes" tabindex="-1"></div></div></section>
<section id="processes" hidden><div class="toolbar"><input id="processSearch" type="search" aria-label="Search processes" placeholder="Search process or PID…"><select id="processKind" aria-label="Process type"><option value="all">All processes</option><option value="user">User space</option><option value="kernel">Kernel threads</option></select><select id="processSort" aria-label="Sort processes"><option value="cpu">CPU ↓</option><option value="memory">Memory ↓</option><option value="pid">PID ↑</option><option value="name">Name A–Z</option></select></div><div class="table-wrap"><table><thead><tr><th>Process</th><th class="numeric">PID</th><th class="numeric">CPU</th><th class="numeric">RSS memory</th><th>State</th><th class="numeric">Threads</th></tr></thead><tbody id="processRows"></tbody></table></div><div class="table-note"><span id="processCount">—</span><span>Select a process for details · 100% CPU = one core · RSS includes shared RAM</span></div></section>
<section id="apps" hidden><p class="section-note debloat-intro"><span><strong>Tracking</strong> collects viewing or ad data.</span> <span><strong>Optional</strong> is a feature you may not use.</span> <span><strong>Keep</strong> is needed by the TV.</span> <span>Disabling keeps the app installed. Uninstalling requires a reinstall to restore it.</span></p><div id="roleFilters" class="filter-chips" role="group" aria-label="Filter by role"></div><p id="impactResult" class="section-note" aria-live="polite"></p><div class="toolbar"><input id="search" type="search" placeholder="Search apps" aria-label="Search apps"><select id="category" aria-label="Area"><option value="all">All areas</option><option value="tracking">Advertising and tracking</option><option value="voice">Voice assistants</option><option value="tv">TV and channels</option><option value="home">Home and menus</option><option value="media">Apps and media</option><option value="ambient">Ambient and art</option><option value="sharing">Multi View and mirroring</option><option value="devices">Bluetooth and devices</option><option value="samsung">Samsung account and SmartThings</option><option value="support">Diagnostics and support</option><option value="commercial">Hotel, shop and factory</option><option value="system">System services</option></select><select id="appStatus" aria-label="App state"><option value="all">All states</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option><option value="running">Running</option><option value="stopped">Not running</option><option value="visible">Menu-visible</option><option value="unknown">Unknown app state</option></select><button id="refresh">Refresh</button></div><div class="table-wrap"><table id="appTable" class="app-table no-sample"><thead><tr><th>App</th><th>Role</th><th>State</th><th>Startup</th><th class="numeric proc-col">CPU</th><th class="numeric proc-col">RAM</th></tr></thead><tbody id="appGrid"></tbody></table><p id="empty" hidden class="empty">No matching apps.</p></div><div class="table-note"><span id="inventorySource">—</span><span id="appCount">—</span></div></section>
<section id="startup" hidden><div class="segmented" role="group" aria-label="Startup views"><button data-startup="apps" aria-pressed="true">App flags</button><button data-startup="services" aria-pressed="false">System services</button></div><div class="toolbar"><input id="startupSearch" type="search" placeholder="Search app or service…" aria-label="Search startup entries"><select id="startupFilter" aria-label="Filter startup entries"><option value="flagged">Can start: flag set, app enabled</option><option value="flags">Flag set, including disabled apps</option><option value="all">All</option></select><button id="refreshStartup">Refresh</button></div><div id="startupApps"><p class="section-note">Disabled apps keep their startup settings. Other components can start enabled apps even with both settings off.</p><div class="table-wrap"><table><thead><tr><th>App</th><th>On boot</th><th>Auto restart</th><th>App state</th></tr></thead><tbody id="startupRows"></tbody></table></div><p class="section-note">Select an app to change its flags.</p></div><div id="startupServices" hidden><div class="table-wrap"><table><thead><tr><th>Service</th><th>Startup</th><th>Current state</th><th>Substate</th></tr></thead><tbody id="serviceRows"></tbody></table></div><p id="serviceNote" class="section-note">System services · read-only</p></div></section>
<section id="mqtt" hidden><div class="panel"><h2>Home Assistant connection</h2><p class="notice">Use a broker such as Mosquitto. The TV shows up in Home Assistant with its sensors and controls.</p><label class="switch"><input id="mqttEnabled" type="checkbox" role="switch"><span>Connect to Home Assistant (MQTT)</span></label><div class="form-grid"><label class="field"><span>Broker host / IP</span><input id="mqttHost" autocomplete="off" placeholder="MQTT broker address"></label><label class="field"><span>Port</span><input id="mqttPort" type="number" min="1" max="65535" value="1883"></label><label class="field"><span>Username</span><input id="mqttUser" autocomplete="off"></label><label class="field"><span>Password</span><input id="mqttPassword" type="password" autocomplete="new-password" placeholder="Blank keeps the saved one"></label></div><label class="switch"><input id="mqttClearPassword" type="checkbox" role="switch"><span>Remove saved password</span></label><label class="switch"><input id="mqttTls" type="checkbox" role="switch"><span>TLS · verify the broker certificate</span></label><label id="mqttCaField" class="field" hidden><span>Custom CA certificate (optional, PEM)</span><textarea id="mqttCa" rows="3"></textarea></label><div class="row"><label class="field"><span>Topic prefix</span><input id="mqttPrefix" value="vetro"></label><label class="field"><span>Device name</span><input id="mqttDevice" value="Vetro"></label></div><div class="row"><label class="field"><span>Send remote key presses</span><select id="mqttKeyMode"><option value="off">Off</option><option value="selected">Only these keys</option><option value="all">All keys</option></select></label><label class="field" id="mqttKeysField" hidden><span>Key codes, comma-separated (the Remapper's Listen shows them)</span><input id="mqttKeys" autocomplete="off" placeholder="103, 108, 28"></label></div><p class="notice">Each press of the physical remote goes to <code>&lt;prefix&gt;/&lt;device&gt;/key</code> as JSON (key, code, source), not retained. Anyone who can read that topic on the broker sees what is pressed: choose only the keys your automations need. Needs root; keys from the phone, the dashboard or Home Assistant are not sent.</p><div class="row"><button id="saveMqtt" class="primary">Save configuration</button></div><p id="mqttCredential" class="notice"></p></div><div class="panel"><h2>Connection</h2><p id="mqttState" aria-live="polite">Reading state…</p><p id="mqttStats" class="notice"></p><div id="mqttSubscriptions"></div><div id="mqttLog" class="notice"></div><p class="notice">Counts show messages sent. The log excludes message contents and passwords.</p></div><div class="panel"><h2>Rules</h2><p class="notice">A trigger opens an app, sends a key or publishes a message. Topics match exactly. Retained messages cannot trigger rules. Rules cannot publish to trigger topics.</p><div class="row"><label class="field"><span>Trigger type</span><select id="mqttTriggerType"><option value="mqtt">MQTT message</option><option value="physical">Physical key</option><option value="http">HTTP trigger</option></select></label><label class="field"><span>Trigger topic / key code / HTTP name</span><input id="mqttTrigger" placeholder="vetro/command/open"></label><label class="field"><span>Required payload (MQTT only; blank = any)</span><input id="mqttMatch"></label></div><div class="row"><label class="field"><span>Action</span><select id="mqttActionType"><option value="launch">Open app</option><option value="key">Send key</option><option value="mqtt">Publish MQTT message</option></select></label><label class="field" id="mqttAppField"><span>App</span><select id="mqttTarget"></select></label><label class="field" id="mqttKeyField" hidden><span>Key</span><select id="mqttKey">${keyOptions()}</select></label><label class="field" id="mqttPublishFields" hidden><span>Destination topic</span><input id="mqttOutput"></label><label class="field" id="mqttPayloadField" hidden><span>Message</span><input id="mqttPayload" maxlength="256"></label><label class="field"><span>Only when the screen is</span><select id="mqttWhen"><option value="">Always</option><option value="on">On</option><option value="off">Off (Picture Off)</option></select></label></div><div class="row"><button id="saveMqttRule">Add rule</button></div><div id="mqttRules"></div></div></section>
<section id="actions" hidden><div id="operationLog" class="panel operation-log"><h2 id="operationSummary" tabindex="-1">History · this session</h2><p id="operationEmpty" class="empty">No changes in this session.</p><div id="operationItems" role="status" aria-live="polite" aria-atomic="true"></div><p class="notice">Shows up to 10 changes until you reload.</p></div></section>

<section id="tvsettings" hidden><div id="settingsGroups" class="tabs" role="tablist" aria-label="Settings and controls"><button type="button" role="tab" data-settings-group="sound" aria-selected="true" tabindex="0">Picture and sound</button><button type="button" role="tab" data-settings-group="network" aria-selected="false" tabindex="-1">Network and inputs</button><button type="button" role="tab" data-settings-group="privacy" aria-selected="false" tabindex="-1">Privacy</button><button type="button" role="tab" data-settings-group="device" aria-selected="false" tabindex="-1">Device</button><button type="button" role="tab" data-settings-group="keys" aria-selected="false" tabindex="-1">Remote keys</button></div><div id="settingsBody"><div class="segmented" id="settingsModes" role="group" aria-label="Settings sections"><button data-settings-mode="picture" aria-pressed="true">Picture</button><button data-settings-mode="audio" aria-pressed="false">Audio</button><button data-settings-mode="network" aria-pressed="false" hidden>Network</button><button data-settings-mode="sources" aria-pressed="false" hidden>Inputs</button><button data-settings-mode="privacy" aria-pressed="false" hidden>Privacy and HbbTV</button><button data-settings-mode="device" aria-pressed="false" hidden>Information</button><button data-settings-mode="advanced" aria-pressed="false" hidden>Advanced</button><button data-settings-mode="catalog" aria-pressed="false" hidden>TV catalog</button></div><div class="toolbar"><input id="settingSearch" type="search" aria-label="Search settings" placeholder="Search settings…"><button id="refreshSettings">Refresh values</button></div><p id="settingStatus" class="section-note" aria-live="polite">Reading from TV…</p><div id="settingGroups"></div></div><div id="settingsKeys" role="tabpanel" hidden><div class="box"><h2>Remote keys</h2><p class="notice">Send remote keys to the TV.</p><div class="row"><button onclick="k('XF86Home')">Home</button><button onclick="k('XF86Back')">Back</button><button onclick="k('XF86AudioRaiseVolume')">Volume +</button><button onclick="k('XF86AudioLowerVolume')">Volume −</button><button onclick="k('XF86AudioMute')">Mute</button><button aria-label="Send Up key" onclick="k('Up')">↑</button><button aria-label="Send Down key" onclick="k('Down')">↓</button><button aria-label="Send Left key" onclick="k('Left')">←</button><button aria-label="Send Right key" onclick="k('Right')">→</button><button onclick="k('Return')">OK</button><button onclick="k('XF86PowerOff')">Power</button></div></div></div></section>
<section id="dns" hidden><div class="panel"><p id="dnsStatus" class="notice">Reading state…</p><p id="dnsResolvers" class="notice"></p><label class="switch"><input id="dnsEnabled" type="checkbox" role="switch"><span>Block the saved domains on the TV</span></label><p class="notice">One domain per line. Add subdomains separately. Some apps can bypass blocking.</p><textarea id="dnsDomains" rows="8" aria-label="Domains to block"></textarea><div class="row"><button id="saveDns" class="primary">Save domains</button><button id="observeDns">Observe requests · 6 seconds</button></div><h3>Observed requests</h3><div id="dnsObserved" class="notice">Use an app while observing, then add the domains you want.</div><h3>Candidate domains</h3><div id="dnsCandidates" class="notice"></div><p class="notice">Candidates start unselected. The TV’s internet-check and clock domains cannot be added. Blocking resumes when Vetro starts.</p></div></section>

<section id="plugins" hidden><div id="pluginTabs" class="tabs" role="tablist" aria-label="Vetro Shards" hidden></div><div id="pluginsBody" class="stack" role="tabpanel" aria-labelledby="ptab-manage"><div class="panel"><p class="notice">Reading…</p></div></div><div id="pluginPage" role="tabpanel" hidden><iframe id="pluginFrame" class="plugin-frame" title="Vetro Shard page" sandbox="allow-scripts"></iframe></div></section>
<section id="vetroui" hidden>${tunerPage.defs}<div id="uiTabs" class="tabs" role="tablist" aria-label="Vetro UI"><button type="button" role="tab" id="utab-overview" data-ui-tab="overview" aria-controls="uiPanel-overview" aria-selected="true" tabindex="0">Overview</button><button type="button" role="tab" id="utab-launcher" data-ui-tab="launcher" aria-controls="uiPanel-launcher" aria-selected="false" tabindex="-1">Launcher</button><button type="button" role="tab" id="utab-tuner" data-ui-tab="tuner" aria-controls="uiPanel-tuner" aria-selected="false" tabindex="-1">Live TV</button><button type="button" role="tab" id="utab-osd" data-ui-tab="osd" aria-controls="uiPanel-osd" aria-selected="false" tabindex="-1">On-screen displays</button></div><div id="uiPanel-overview" role="tabpanel" aria-labelledby="utab-overview"><div id="uiOverview" class="stack"><div class="panel"><p class="notice">Reading…</p></div></div></div><div id="uiPanel-launcher" role="tabpanel" aria-labelledby="utab-launcher" hidden><div id="dock"><div id="dockTabs" class="tabs subtabs" role="tablist" aria-label="Launcher"><button type="button" role="tab" id="dtab-row" data-dock-tab="row" aria-controls="dockRow" aria-selected="true" tabindex="0">Row<span id="dtab-row-draft" class="tab-draft" hidden>Unsaved</span></button><button type="button" role="tab" id="dtab-apps" data-dock-tab="apps" aria-controls="dockApps" aria-selected="false" tabindex="-1">All apps</button><button type="button" role="tab" id="dtab-cards" data-dock-tab="cards" aria-controls="dockCards" aria-selected="false" tabindex="-1">Control center<span id="dtab-cards-draft" class="tab-draft" hidden>Unsaved</span></button><button type="button" role="tab" id="dtab-settings" data-dock-tab="settings" aria-controls="dockSettings" aria-selected="false" tabindex="-1">Home and sources</button></div><span id="rowAnnouncement" role="status"></span><div id="dockRow" role="tabpanel" aria-labelledby="dtab-row"><div class="panel"><p class="notice">Reading…</p></div></div><div id="dockApps" role="tabpanel" aria-labelledby="dtab-apps" hidden><div class="panel"><p class="notice">Reading…</p></div></div><div id="dockCards" role="tabpanel" aria-labelledby="dtab-cards" hidden><div class="panel"><p class="notice">Reading…</p></div></div><div id="dockSettings" role="tabpanel" aria-labelledby="dtab-settings" hidden><div class="panel"><p class="notice">Reading…</p></div></div></div></div><div id="uiPanel-tuner" role="tabpanel" aria-labelledby="utab-tuner" hidden><div id="tuner" class="stack"><div class="dock-layout"><div class="dock-left panel"><h3>Preview</h3><p class="section-note">Sample channels.</p><div id="tunerShow"></div></div><div class="stack ui-side"><div id="tunerBody" class="quick-group"><p class="notice">Reading…</p></div><section class="quick-group tuner-static" aria-labelledby="tunerKeysTitle"><h2 class="section-title" id="tunerKeysTitle">${sectionIcon('keys')}Remote buttons</h2>${tunerPage.keysMarkup()}</section></div></div></div></div><div id="uiPanel-osd" role="tabpanel" aria-labelledby="utab-osd" hidden><div id="osd" class="stack"><div class="panel"><p class="notice">Reading…</p></div></div></div></section>
<section id="remote" hidden><div class="layout"><div class="box"><h2>Step 1 · Listen to the remote</h2><p class="notice">Select a device, start listening and press a key. Keys keep working normally. Listening stops after 2 minutes.</p><label class="field"><span>Physical device</span><select id="device"><option value="">Loading…</option></select></label><div class="row"><button id="observe" class="primary">Start listening</button></div><div id="keyEvent" role="status" aria-live="polite">No key captured</div><p id="inputStatus" class="muted" aria-live="polite">Interception off</p></div>
<div class="box"><h2>Step 2 · Create a shortcut</h2><label class="field"><span>Captured key code</span><input id="inputCode" type="number" min="0" max="767" placeholder="Press a key while listening"></label><label class="field" id="pressField" hidden><span>Press</span><select id="rulePress"><option value="physical">Single press</option><option value="double">Double press</option><option value="hold">Hold</option></select></label><p id="pressNote" class="notice" aria-live="polite" hidden></p><label class="field"><span>Action</span><select id="ruleAction"><option value="launch">Open app</option><option value="key">Send key</option><option value="screenoff">Turn off screen (keep sound)</option><option value="none" id="ruleActionNone">Do nothing (switch the key off)</option></select></label><label class="field" id="targetAppField"><span>App to open</span><select id="targetApp"><option value="">Select an app…</option></select></label><label class="switch" id="hiddenAppsField"><input type="checkbox" role="switch" id="showHiddenApps"><span>Show hidden apps (advanced)</span></label><label class="field" id="targetKeyField" hidden><span>Key to send</span><select id="targetKey"><option value="">Select a key…</option>${keyOptions()}</select></label><p id="screenOffNote" class="notice" hidden>The picture goes off and the sound plays on. Press any key to bring the picture back (Volume and Power do not). Shortcuts need the remote interception on.</p><p id="blockNote" class="notice" hidden>The key stops doing anything: Vetro holds it back and runs nothing. Like every shortcut it needs the remote interception on, and the key works as before while Listen is on or before Vetro starts. Delete the shortcut to get the key back.</p><label class="field" id="ruleWhenField"><span>Only when the screen is</span><select id="ruleWhen"><option value="">Always</option><option value="on">On</option><option value="off">Off (Picture Off)</option></select></label><p id="ruleWhenNote" class="notice" hidden>With the picture off, only Power (and Volume and Mute, when Vetro’s Volume bar is off) reach a shortcut: any other key brings the picture back and does nothing else. If Vetro cannot read the TV’s picture state, a shortcut with this choice does not run.</p><p id="sourceChoicesStatus" class="notice">Open the Remapper to read this display’s inputs.</p><div class="row"><button id="saveRule" class="primary">Save shortcut</button></div><label class="switch"><input id="filter" type="checkbox" role="switch"><span>Remote interception</span></label><p class="notice">Saved on the TV and restored when Vetro starts. Interception covers every physical remote; listening pauses interception.</p></div></div><div class="box"><h2>Shortcuts</h2><div id="rules">No shortcuts yet. Capture a key and choose what it does.</div></div></section></div></main><div id="overlay" class="overlay" hidden></div><aside id="detail" class="drawer" role="dialog" aria-modal="true" aria-label="Details" hidden></aside><div id="feedback" role="status" hidden></div><div id="actionToast" aria-hidden="true" hidden></div><dialog id="aboutDialog" class="about" aria-labelledby="aboutTitle"><div class="about-body">
<div class="about-top"><div class="about-brand"><img src="/icon.png" alt="" width="44" height="44"><div><h2 id="aboutTitle">About Vetro</h2><small id="aboutVersion"></small></div></div><button type="button" id="aboutClose" aria-label="Close About Vetro">Close</button></div>
<p class="about-lead"><strong>A TV manager for Samsung Tizen.</strong></p>
<div class="about-maker"><img class="about-photo" alt="Andrea Ricci" width="88" height="88"><div><h3>Made by Andrea Ricci</h3><p>Free and open source (MIT). Questions and reports from your TV go to Discord or GitHub.</p></div></div>
<ul class="about-list"><li><strong>Vetro TV Tuner</strong><span>Banner, Channel list, Channel pad and TV guide over live TV.</span></li><li><strong>Vetro launcher</strong><span>Your own row of apps on the Home key, with a Control center.</span></li><li><strong>Privacy and cleanup</strong><span>Switch off ads, viewing-data collection, voice assistants and apps you don’t use.</span></li><li><strong>Remapper</strong><span>Make a remote button open an app or press another key.</span></li><li><strong>Also</strong><span>Shards (plugins), DNS blocking, TV settings and signed updates.</span></li></ul>
<div class="about-links"><a class="primary" href="https://discord.gg/Pe9BmthUar" target="_blank" rel="noopener noreferrer">Discord ↗</a><a href="https://github.com/andrearicci93/vetro" target="_blank" rel="noopener noreferrer">GitHub ↗</a><a href="https://github.com/andrearicci93/vetro/issues/new?template=log_report.yml" target="_blank" rel="noopener noreferrer">Add your TV ↗</a><a href="https://github.com/andrearicci93/vetro/blob/main/CHANGELOG.md" target="_blank" rel="noopener noreferrer">Changelog ↗</a></div>
<p class="about-fine">Vetro builds on <a href="https://github.com/chris-ritsen/samsung-tv-root" target="_blank" rel="noopener noreferrer">Chris Ritsen’s Samsung TV root research</a>. Contributors are credited in the README. Experimental software, provided as is, not affiliated with Samsung.</p>
</div></dialog>
<script src="/i18n.js" data-known="es"></script>
<script>
'use strict';
/* Language: ?lang=en|es|cs (remembered in this browser), then the browser's language, then English. t() falls back to English. */
var I18N=${JSON.stringify(I18N)};
/* A language with a file of its own (i18n-xx.js) is loaded and drawn by i18n.js; here it only has to be known. */
if(typeof window!=='undefined'&&window.VETRO_TEXTS)I18N[window.VETRO_TEXTS.lang]=window.VETRO_TEXTS.texts;
var LANG=(function(){var q=typeof location!=='undefined'&&/[?&]lang=([a-z]{2})(?:&|$)/.exec(location.search||''),saved=null,nav;
 try{if(q&&(q[1]==='en'||I18N[q[1]]))localStorage.setItem('vetro.lang',q[1]);saved=localStorage.getItem('vetro.lang')}catch(e){}
 if(saved==='en'||I18N[saved])return saved;nav=typeof navigator!=='undefined'&&String(navigator.language||'').slice(0,2).toLowerCase();return I18N[nav]?nav:'en'})();
function t(s){var d=I18N[LANG];return d&&Object.prototype.hasOwnProperty.call(d,s)?d[s]:s}
// Translates the text, title and aria-label of the elements under root whose whole text is a known string.
function translateStatic(root){if(LANG==='en'||!root||typeof document.createTreeWalker!=='function')return;
 var w=document.createTreeWalker(root,4),n,v;while((n=w.nextNode())){v=n.nodeValue.trim();if(v&&t(v)!==v)n.nodeValue=n.nodeValue.replace(v,t(v))}
 [root].concat(Array.prototype.slice.call(root.querySelectorAll('[title],[aria-label]'))).forEach(function(e){['title','aria-label'].forEach(function(a){var x=e.getAttribute(a);if(x&&t(x)!==x)e.setAttribute(a,t(x))})})}
// The language picker at the foot of the side menu: the page reloads in the chosen language, which ?lang= remembers.
(function(){var box=typeof document!=='undefined'&&document.getElementById&&document.getElementById('langPick');if(!box||!box.querySelectorAll)return;
 Array.prototype.forEach.call(box.querySelectorAll('button[data-lang]'),function(b){var on=b.getAttribute('data-lang')===LANG;b.setAttribute('aria-pressed',on?'true':'false');
  b.onclick=function(){if(!on)location.search='?lang='+b.getAttribute('data-lang')}})})();
if(LANG!=='en'&&typeof document!=='undefined'&&document.documentElement){document.documentElement.lang=LANG;['sidebar','pageTitle','pageSubtitle','quickTabs'].forEach(function(id){translateStatic(document.getElementById(id))})}
/* Regular expressions are built once, here, before any function can run. */
var HTML_SPECIAL_RE=/[&<>"']/g,MIXED_RE=/Mixed/,UNKNOWN_RE=/Unknown/,ENABLED_RE=/^enabled/,KEY_CODE_RE=/^\\d{1,3}$/,SPACES_RE=/\\s+/,NETWORK_QUERY_RE=/^(network)$/,SOURCES_QUERY_RE=/input|source|hdmi/,DEVICE_QUERY_RE=/model|firmware|region|smart hub/,VERSION_RE=/^\\d+(\\.\\d+)*$/,SHA256_I_RE=/^[0-9a-f]{64}$/i,SHA256_RE=/^[0-9a-f]{64}$/,UPDATE_FILE_RE=/^vetro-update-[0-9.]+[.]json$/;
var inventory=[], appNameCount={}, rules=[], reservedKeys=[], remapTuner=false, selected=null, feedbackTimer, lastSeq=0, lastDevice=null, closeFocus=null;
// #89: the Quick settings switches wait for the app list. A failed or empty read, or one that takes over 30 s, is said
// on the switch with a Retry button, instead of 'Reading apps…' for ever.
var appsState={state:'loading',error:null},appsSlowTimer=null;
var $=function(id){return document.getElementById(id)};
function appLabel(a){var n=a.name||a.appId;return appNameCount[n]>1?n+' ('+a.appId+')':n}
function esc(s){return String(s==null?'—':s).replace(HTML_SPECIAL_RE,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function say(s){$('feedback').textContent=s;$('feedback').hidden=false;clearTimeout(feedbackTimer);feedbackTimer=setTimeout(function(){$('feedback').hidden=true},6000)}
// A request that gets no answer is cancelled, so a half-open connection cannot leave a busy flag set until the page is reloaded.
// The slowest honest answer is a package install or a quick win, a minute or so.
var API_TIMEOUT_MS=120000;
function api(url,body){var ac=typeof AbortController==='function'?new AbortController():null,timer=ac?setTimeout(function(){ac.abort()},API_TIMEOUT_MS):null,opts=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};if(ac)opts.signal=ac.signal;
 if(url==='/update')opts.cache='no-store';
 function done(){if(timer)clearTimeout(timer)}
 return fetch(url,opts).then(function(r){return r.json().then(function(d){if(!r.ok||d.ok===false){var e=Error(d.error||'Action failed');e.data=d;throw e}return d})}).then(function(d){done();return d},function(e){done();if(e&&e.name==='AbortError')throw Error('The TV did not answer in time');throw e})}
function bytes(n){return n==null?'Unavailable':n<1048576?Math.round(n/1024)+' KB':(n/1048576).toFixed(1)+' MB'}
function icon(a){var initial=(a.name||a.appId||'').trim().slice(0,1).toUpperCase(),fallback=a.show?'<span>'+esc(initial)+'</span>':'<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m12 3 8 4v10l-8 4-8-4V7Z M4 7l8 4 8-4 M12 11v10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';return '<span class="icon">'+fallback+(a.iconPath&&!iconSkipped(a.appId)?'<img alt="" loading="lazy" src="/apps/icon?appId='+encodeURIComponent(a.appId)+'" data-icon="'+esc(a.appId)+'" onerror="iconGone(this)">':'')+'</span>';}
// An icon the service cannot give (it answers 404, which the browser does not keep) is not asked for again each time a
// table is drawn: a live sample redraws the app rows. It is tried again after ICON_RETRY_MS, or as soon as the app list is
// read again (loadApps), so a failure that passes does not stay. Only a picture still on the page counts: one dropped by a
// redraw while loading is not missing. A full map stops recording, which only means asking again.
var iconMissing=new Map(),ICON_RETRY_MS=300000;
function iconSkipped(id){var t=iconMissing.get(id);if(t==null)return false;if(Date.now()-t<ICON_RETRY_MS)return true;iconMissing.delete(id);return false}
function iconGone(img){var id=img.getAttribute('data-icon');if(id&&img.isConnected!==false&&iconMissing.size<1000)iconMissing.set(id,Date.now());img.remove()}


// The app list and the process sample do not depend on each other: ask for both at once, then draw the monitor after the list as before.
function refreshAppsAndMonitor(){return Promise.all([loadApps(true,true),api('/monitor')]).then(function(r){return drawMonitor(r[1])})}
// The apps a shortcut can open: the ones with an icon, and on request the hidden ones (no icon, nodisplay in the manifest: Samsung's screensaver launcher, for example).
// Factory, hotel and shop apps and disabled ones are never offered. The Home Assistant rule list has the same apps.
function fillAppPickers(){var ok=function(a){return !a.disabled&&!a.launchRisk&&a.appId!==NOT_LAUNCHABLE&&String(a.appId).indexOf(NOT_LAUNCHABLE+'.')!==0},by=function(a,b){return(a.name||a.appId).localeCompare(b.name||b.appId)||a.appId.localeCompare(b.appId)};var shown=inventory.filter(function(a){return a.show&&ok(a)}).sort(by),box=$('showHiddenApps'),hidden=box&&box.checked?inventory.filter(function(a){return !a.show&&ok(a)}).sort(by):[];appNameCount={};shown.concat(hidden).forEach(function(a){var n=a.name||a.appId;appNameCount[n]=(appNameCount[n]||0)+1});var opt=function(a){return '<option value="'+esc(a.appId)+'">'+esc(appLabel(a))+'</option>'};var html='<option value="">Select an app…</option>'+shown.map(opt).join('')+(hidden.length?'<optgroup label="Hidden apps (advanced)">'+hidden.map(opt).join('')+'</optgroup>':'');var pa=$('targetApp').value,pm=$('mqttTarget').value;$('targetApp').innerHTML=html;$('mqttTarget').innerHTML=html;$('targetApp').value=pa;$('mqttTarget').value=pm}
function loadApps(refresh,strict){appsState={state:'loading',error:null};clearTimeout(appsSlowTimer);appsSlowTimer=setTimeout(function(){if(appsState.state==='loading'){appsState={state:'slow',error:null};renderQuick();}},30000);if(!inventory.length)renderQuick();return api('/apps'+(refresh?'?refresh=1':'')).then(function(d){clearTimeout(appsSlowTimer);iconMissing.clear();appsState=d.apps&&d.apps.length?{state:'ok',error:null}:{state:'empty',error:d.registryError||null};if(strict&&d.registryError)throw Error('TV registry unavailable: '+d.registryError);inventory=d.apps;if(currentPanel==='vetroui')renderDock();$('inventorySource').textContent=d.registryError?'Basic list from the Vetro app on the TV · details need root access':d.source==='package registry + public probe'?'App information from the TV · expand a row for components':'Basic list from the Vetro app on the TV';if(currentPanel==='apps')render();fillAppPickers();if(bootData){bootData.apps=inventory;renderStartup()}renderQuick();return d;}).catch(function(e){clearTimeout(appsSlowTimer);if(appsState.state!=='empty')appsState={state:'error',error:e.message};renderQuick();if(strict)throw e;$('appGrid').textContent='Inventory unavailable. '+e.message;say(e.message)})}
function appsChip(){var s=appsState.state,retry=' <button data-apps-retry>Retry</button>',why=String(appsState.error||'').slice(0,120);
 if(s==='loading')return chip('Reading apps…');
 if(s==='slow')return chip('Still reading the app list…','partial')+retry;
 if(s==='error')return chip('App list not read'+(why?' · '+why:''),'partial')+retry;
 return chip(why?'App list unavailable · '+why:'No apps found','partial')+retry;}
var NOT_LAUNCHABLE=${JSON.stringify(require('./remap.js').NOT_LAUNCHABLE_PREFIX)};
var SEND_KEY_LABELS=${JSON.stringify(sendKeyLabels)};
// Double press and Hold: the app keys they work on and their times, from remap-gestures.js.
var PRESS=${JSON.stringify(require('./remap-gestures.js').client())},PRESS_NAMES={physical:'Single press',double:'Double press',hold:'Hold'};
var BASE_KEY_OPTIONS=${JSON.stringify(keyOptions(false))}, inputChoices={items:[],currentSourceType:null,error:null}, inputChoicesPending=null, inputSelectionBusy=false, inputChoicesGeneration=0;
function inputKeyLabel(key){return (SEND_KEY_LABELS[key]||key)+(key.indexOf('KEY_INPUT_')===0?' input':' key')}
function updateInputKeyChoices(){
 var items=(inputChoices.items||[]).filter(function(x){return !!x.key}),html='<option value="">Select a key…</option>'+(items.length?'<optgroup label="Inputs">'+items.map(function(x){SEND_KEY_LABELS[x.key]=x.label;return '<option value="'+esc(x.key)+'">'+esc(x.label)+'</option>'}).join('')+'</optgroup>':'')+BASE_KEY_OPTIONS;
 ['targetKey','mqttKey'].forEach(function(id){var node=$(id),value=node.value;node.innerHTML=html;if(value)node.value=value});
 if($('sourceChoicesStatus'))$('sourceChoicesStatus').textContent=inputChoices.error?'Could not read inputs: '+inputChoices.error:inputChoices.warning|| (items.length?'Input choices match this display.':'No inputs reported by this display.');
 showRules();
}
function loadInputChoices(fresh){
 if(inputChoicesPending)return fresh?inputChoicesPending.then(function(){return loadInputChoices()}):inputChoicesPending;
 var generation=inputChoicesGeneration;
 inputChoicesPending=api('/inputs').then(function(d){if(!Array.isArray(d.items))throw Error('Input list unreadable');if(generation!==inputChoicesGeneration)return d;inputChoices=d;inputChoices.error=null;updateInputKeyChoices();if(tvSettingsData)renderTVSettings();return d;}).catch(function(e){if(generation!==inputChoicesGeneration)return null;inputChoices={items:[],currentSourceType:null,error:e.message};updateInputKeyChoices();if(tvSettingsData)renderTVSettings();return null;}).finally(function(){inputChoicesPending=null});
 return inputChoicesPending;
}
function renderInputChoices(){
 var d=inputChoices,items=d.items||[],current=items.filter(function(x){return x.sourceType===d.currentSourceType})[0];
 var body=d.error?'<p class="notice">Could not read inputs: '+esc(d.error)+'</p>':!items.length?'<p class="notice">No inputs reported yet.</p>':'<p class="notice">Current input: '+esc(current?current.label:'Unknown')+'</p><div class="row">'+items.map(function(x){return '<button data-input-source="'+x.sourceType+'" aria-pressed="'+(x.sourceType===d.currentSourceType?'true':'false')+'" '+(inputSelectionBusy?'disabled':'')+'>'+esc(x.label)+'</button>'}).join('')+'</div>';
 return '<div class="panel"><h2>Inputs</h2>'+body+'<div class="row"><button data-refresh-inputs '+(inputSelectionBusy?'disabled':'')+'>Refresh inputs</button></div></div>';
}
function selectInputChoice(type,button){
 if(inputSelectionBusy)return Promise.resolve(false);
 var item=(inputChoices.items||[]).filter(function(x){return x.sourceType===type})[0];if(!item){say('That input is no longer available. Refresh inputs.');return Promise.resolve(false)}
 inputSelectionBusy=true;inputChoicesGeneration++;
 return runUiOperation('settings','Switch input',item.label,button,function(mark){renderTVSettings();return api('/inputs',{sourceType:type}).then(function(d){if(d.currentSourceType!==type)throw Error('Selected input was not confirmed');inputChoices.currentSourceType=type;var message=item.label+' selected.';mark(message,'Checked on the TV');return {resultLabel:'Checked on the TV',message:message}});}).finally(function(){inputSelectionBusy=false;return loadInputChoices(true)});
}
var componentAvailability=${componentAvailability.toString()},verifiedDisableIds=${JSON.stringify(verifiedDisableIds)};
function depList(list){return !list?'Unknown':!list.length?'None declared':list.map(function(d){return '<div class="deps">'+esc(d.packageId)+'<small>'+esc(d.type)+(d.version?' · version '+esc(d.version):'')+'</small></div>'}).join('')}
function commandButton(id,label,reason,primary){return '<div class="drawer-command"><button id="'+id+'"'+(primary?' class="primary"':'')+(reason?' disabled':'')+' aria-describedby="'+id+'Reason"'+'>'+label+'</button>'+'<p id="'+id+'Reason" class="muted"'+(reason?'':' hidden')+'>'+esc(reason||'')+'</p>'+'</div>';}
function detailMarkup(a){
 var cap=componentAvailability(a,inventory,verifiedDisableIds),u=usage([a]);
 var stopReason=cap.flags.reason||(!u.known?'Process state is unavailable. Refresh state to check it.':!u.count?'No linked processes in the latest sample.':'');
 return '<button id="closeDetail">Close ×</button>'+icon(a)+'<h2>'+esc(a.name||a.appId)+'</h2><code>'+esc(a.appId)+'</code>'+'<div class="drawer-about">'+(a.purpose?'<p>'+esc(a.purpose)+'</p>':'')+'<div class="row">'+roleChip(a.role)+'<span class="muted">'+esc(areaLabels[a.area]||'')+'</span></div>'+((a.startsOn||[]).length?'<p class="notice">The firmware starts it on '+esc(a.startsOn.join(' and '))+'s. Disable it to block those launches.</p>':'')+((a.access||[]).length?'<p class="notice">May use: '+esc(a.access.join(', '))+'.</p>':'')+(Array.isArray(a.referencedBy)?(a.referencedBy.length?'<details><summary>Mentioned by '+a.referencedBy.length+' other package'+(a.referencedBy.length===1?'':'s')+'</summary><p class="notice">These packages mention this one. Dependencies are listed separately.</p><ul class="member-list">'+a.referencedBy.map(function(r){return '<li><span class="small-mono">'+esc(r)+'</span></li>'}).join('')+'</ul></details>':'<p class="notice">No other package in this firmware names it.</p>'):'')+'</div>'+
 '<div class="drawer-state"><span>App state <strong id="componentAppState">'+groupTag({members:[a]})+'</strong></span><span>Processes <span id="componentRuntime">'+runtimeTag(u)+'</span></span></div>'+
 '<div class="component-tools"><h3>Actions</h3><div class="drawer-actions">'+commandButton('launchApp','Open app',cap.launch.reason,true)+commandButton('toggleApp',a.disabled?'Enable':'Disable',cap.toggle.reason)+commandButton('stopComponent','Stop now',stopReason)+commandButton('uninstallComponent','Uninstall package',cap.uninstall.reason)+'</div>'+
 '<div id="componentConfirmation" class="component-confirmation" hidden></div><p id="componentProgress" class="notice" role="status" aria-live="polite"></p><p id="componentUsage" class="notice">'+(u.known?u.count+' linked processes':'Process state unknown')+' · CPU '+number(u.cpu)+(u.cpu==null?'':'%')+' · RSS '+memory(u.rss)+'. RSS includes shared RAM.</p>'+
 '<h3>Startup</h3><label class="switch"><input type="checkbox" role="switch" id="bootFlag" '+(a.onboot?'checked':'')+' '+(!cap.flags.allowed||a.onboot==null?'disabled':'')+'><span>Start at boot'+(a.onboot==null?' · Unknown':'')+'</span></label><label class="switch"><input type="checkbox" role="switch" id="restartFlag" '+(a.autorestart?'checked':'')+' '+(!cap.flags.allowed||a.autorestart==null?'disabled':'')+'><span>Restart automatically'+(a.autorestart==null?' · Unknown':'')+'</span></label><p class="muted">'+esc(cap.flags.reason||'Startup settings are saved separately. Other components can start the app.')+'</p>'+quickNote(a)+'<button id="refreshDetail">Refresh state</button></div>'+
 '<details class="component-tools"><summary>Package details</summary><dl><dt>Package</dt><dd>'+esc(a.packageId)+'</dd><dt>Version</dt><dd>'+esc(a.version)+'</dd><dt>Size</dt><dd>'+bytes(a.size)+'</dd><dt>Author</dt><dd>'+esc(a.author)+'</dd><dt>Category</dt><dd>'+esc(categories[a.category]||'Other')+'<br><span class="muted">'+esc(a.categoryReason||'Classification unavailable')+'</span></dd><dt>Type</dt><dd>'+esc(a.type)+' · '+esc(a.component)+'</dd><dt>System</dt><dd>'+(a.system==null?'Unknown':a.system?'Yes':'No')+'</dd><dt>Removable</dt><dd>'+(a.removable==null?'Unknown':a.removable?'Yes':'No')+'</dd></dl><h3>Declared dependencies</h3>'+depList(a.dependencies)+'<h3>Declared dependents</h3>'+depList(a.dependents)+'<p class="notice">Registry dependencies only. Other links may exist.</p></details>';
}
function detail(id){
 if(componentBusy){say('Wait for the current action to finish.');return}
 selected=inventory.find(function(a){return a.appId===id});if(!selected)return;
 var a=selected;if($('detail').hidden)closeFocus=document.activeElement;$('detail').innerHTML=detailMarkup(a);$('detail').scrollTop=0;
 $('overlay').hidden=false;$('detail').hidden=false;syncOverlayBackground();$('closeDetail').focus();$('closeDetail').onclick=closeDetail;
 bindComponentControls(a);
 if(!processData||Date.now()-processAt>=30000)sampleOnce();
}
function focusableWithin(box){return [].slice.call(box.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex]:not([tabindex="-1"])')).filter(function(n){return n.getClientRects().length&&!n.closest('[inert]')})}
function containFocus(box,e){
 if(e.key!=='Tab')return;
 var nodes=focusableWithin(box),first=nodes[0],last=nodes[nodes.length-1];
 if(!first){e.preventDefault();box.focus();return}
 if(!box.contains(document.activeElement)||e.shiftKey&&document.activeElement===first){e.preventDefault();(e.shiftKey?last:first).focus()}
 else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
}
function syncOverlayBackground(){
 var menu=navOpen(),drawer=!$('detail').hidden;
 document.querySelector('.main').inert=menu||drawer;
 document.querySelector('.topbar').inert=menu||drawer;
 $('sidebar').inert=drawer;
}
function closeDetail(){
 $('detail').hidden=true;$('overlay').hidden=true;syncOverlayBackground();
 if(closeFocus&&closeFocus.isConnected)closeFocus.focus();else $('pageHeading').focus();
 closeFocus=null;
}
$('overlay').onclick=closeDetail;document.addEventListener('keydown',function(e){if($('detail').hidden)return;if(e.key==='Escape'){e.preventDefault();closeDetail();return}containFocus($('detail'),e)});
$('search').oninput=render;$('category').onchange=render;$('refresh').onclick=function(){loadApps(true)};
function showRules(){renderMqttRules();
 var lock='<svg class="lock-icon" viewBox="0 0 24 24" role="img" aria-label="Locked"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></svg>';
 var held=reservedKeys.map(function(k){return '<div class="rule rule-locked" data-held="'+esc(k.code)+'"><div>'+lock+' '+(k.icon?remoteKey(k.icon,k.label)+' ':'')+'Key <code>'+esc(k.code)+'</code> ('+esc(k.label)+') → '+esc(k.name)+' <span class="muted">Vetro UI'+(k.live?'':' · waits for a launcher')+'</span></div><button data-open-ui="osd">Open Vetro UI</button></div>'}).join('');
 var mine=pressOrder(rules).map(function(r){var a=r.actions[0],name=a.type==='launch'?appLabel(inventory.find(function(x){return x.appId===a.appId})||{appId:a.appId}):a.type==='key'?inputKeyLabel(a.key):a.type==='screenoff'?'Turn off screen':a.type==='none'?'Nothing (key off)':a.type;var over=r.enabled&&r.trigger.type==='physical'&&reservedKeys.some(function(k){return k.live&&k.code===String(r.trigger.value)});var tk=!over&&remapTuner&&r.enabled&&r.trigger.type==='physical'?UI_TUNER_KEYS.filter(function(k){return k.code===String(r.trigger.value)})[0]:null;var gest=PRESS_NAMES[r.trigger.type]&&r.trigger.type!=='physical';return '<div class="rule"><div>'+(r.trigger.type==='physical'||gest?'Key <code>'+esc(r.trigger.value)+'</code>'+pressLabel(r):'<code>'+esc(r.trigger.type)+' / '+esc(r.trigger.value)+'</code>')+' → '+esc(name)+whenTag(r)+pressTags(r)+' <span class="muted">'+(r.enabled?'':'(off)')+'</span>'+(over?' <span class="tag">Overridden by Vetro UI</span>':'')+(tk?' <span class="tag">Live TV does not get '+esc(tk.label)+'</span>':'')+'</div><button class="danger" data-delete="'+esc(r.id)+'"'+(gest?' aria-label="Delete shortcut: '+esc(PRESS_NAMES[r.trigger.type])+' of key '+esc(r.trigger.value)+'"':'')+'>Delete shortcut</button></div>'}).join('');
 $('rules').innerHTML=held||mine?held+mine:'No shortcuts yet. Capture a key and choose what it does.';syncPress()}
function loadRules(){return api('/remap').then(function(d){if(!Array.isArray(d.rules))throw Error('Shortcut list unreadable');rules=d.rules;reservedKeys=Array.isArray(d.reserved)?d.reserved:[];remapTuner=!!(d.tuner&&d.tuner.enabled);showRules()}).catch(function(e){$('rules').textContent='Could not read the saved shortcuts: '+e.message})}
$('rules').onclick=function(e){if(e.target.dataset.openUi!=null)return switchPanel(e.target.dataset.openUi);var id=e.target.dataset.delete;if(!id)return;var gone=rules.filter(function(r){return r.id===id})[0],next=rules.filter(function(r){return r.id!==id});
 // A Double press or a Hold needs its key's Single press: deleting the last one asks first and deletes them with it, never one without telling.
 if(gone&&gone.trigger.type==='physical'&&!next.some(function(r){return r.trigger.type==='physical'&&r.trigger.value===gone.trigger.value})){var with_=pressesOf(gone.trigger.value);if(with_.length){if(!confirm('Key '+gone.trigger.value+' also has '+with_.map(function(r){return 'a '+PRESS_NAMES[r.trigger.type]}).join(' and ')+'. '+(with_.length===1?'It works':'They work')+' only with the Single press, so '+(with_.length===1?'it is':'they are')+' deleted too. Delete '+(with_.length===1?'both':'all of them')+'?'))return;next=next.filter(function(r){return with_.indexOf(r)<0})}}
 return saveRuleSet(next,'Delete shortcut',e.target)};
// The Double press and Hold rules of a key, and the list with each one right after its key's Single press.
function pressesOf(code,list){
 var matches=(list||rules).filter(function(rule){return (rule.trigger.type==='double'||rule.trigger.type==='hold')&&rule.trigger.value===code});
 return matches.sort(function(left,right){return (left.trigger.type==='hold')-(right.trigger.type==='hold')})}
function pressOrder(list){var out=[];list.forEach(function(r){var g=r.trigger.type==='double'||r.trigger.type==='hold';if(g&&list.some(function(p){return p.trigger.type==='physical'&&p.trigger.value===r.trigger.value}))return;out.push(r);if(r.trigger.type==='physical'&&out.filter(function(p){return p.trigger.type==='physical'&&p.trigger.value===r.trigger.value}).length===1)pressesOf(r.trigger.value,list).forEach(function(gesture){out.push(gesture)})});return out}
function pressLabel(r){return r.trigger.type!=='physical'||pressesOf(r.trigger.value).length?' · '+esc(PRESS_NAMES[r.trigger.type]):''}
// Where the wait shows: on a Single press that now runs later because its key has a Double press (on) or a Hold (on).
function pressTags(rule){if(rule.trigger.type!=='physical'||!rule.enabled)return '';var active=pressesOf(rule.trigger.value).filter(function(gesture){return gesture.enabled});if(!active.length)return '';return active.some(function(gesture){return gesture.trigger.type==='double'})?' <span class="tag">Waits '+PRESS.doubleMs/1000+' s for a second press</span>':' <span class="tag">Runs when you let go</span>'}
function pressKey(code){return PRESS.keys.filter(function(k){return k.code===String(+code)})[0]||null}
function pressChoice(){return $('pressField').hidden?'physical':$('rulePress').value}
// The Press choice shows only for the app keys; what it says depends on the choice and on the key's saved shortcuts.
// Another key starts again from Single press; Do nothing is offered for a Single press only.
var pressCode=null;
function syncPress(){var code=$('inputCode').value,key=KEY_CODE_RE.test(code)?pressKey(code):null;$('pressField').hidden=!key;if(!key||key.code!==pressCode)$('rulePress').value='physical';pressCode=key&&key.code;var p=pressChoice(),note='';
 $('ruleActionNone').disabled=p!=='physical';if(p!=='physical'&&$('ruleAction').value==='none'){$('ruleAction').value='launch';$('ruleAction').onchange.call($('ruleAction'))}
 if(key){code=key.code;var hasSingle=rules.some(function(r){return r.trigger.type==='physical'&&r.trigger.value===code&&r.enabled}),first=hasSingle?'':' Save a Single press shortcut on this key first: a Double press or a Hold adds to it.';
  if(p==='double')note='Press '+key.label+' twice quickly. While a Double press is saved, a single press of the key runs '+PRESS.doubleMs/1000+' s after you let go, to see if a second press follows.'+first;
  else if(p==='hold')note='Hold '+key.label+' for '+PRESS.holdMs/1000+' s. Requires a remote that reports when you release the key.'+first;
  else if(pressesOf(code).some(function(r){return r.enabled&&r.trigger.type==='double'}))note='This key has a Double press, so its single press runs '+PRESS.doubleMs/1000+' s after you let go.'}
 $('pressNote').textContent=note;$('pressNote').hidden=!note}
$('inputCode').oninput=syncPress;$('rulePress').onchange=syncPress;
function saveGesture(code,press,kind,id,button){
 if(kind==='none'){say('Do nothing is only for a Single press.');return}
 if(!rules.some(function(r){return r.trigger.type==='physical'&&r.trigger.value===code&&r.enabled})){say('Save a Single press shortcut on key '+code+' first: a '+PRESS_NAMES[press]+' adds to it.');return}
 var next=rules.filter(function(r){return !(r.trigger.type===press&&r.trigger.value===code)});
 next.push({id:press+'_'+code,enabled:true,trigger:{type:press,value:code},actions:[kind==='screenoff'?{type:'screenoff'}:kind==='key'?{type:'key',key:id}:{type:'launch',appId:id}].concat($('ruleWhen').value?[{type:'when',screen:$('ruleWhen').value}]:[])});
 return saveRuleSet(next,'Save '+PRESS_NAMES[press],button).then(function(ok){if(ok){$('rulePress').value='physical';syncPress()}return ok})}
function ruleGuard(r){var g=(r.actions||[]).filter(function(a){return a.type==='when'})[0];return g?g.screen:null}
function whenTag(r){var g=ruleGuard(r);return g?' <span class="tag">Only when the screen is '+esc(g)+'</span>':''}
$('ruleWhen').onchange=function(){$('ruleWhenNote').hidden=this.value!=='off'};
$('showHiddenApps').onchange=fillAppPickers;
$('ruleAction').onchange=function(){$('targetAppField').hidden=$('hiddenAppsField').hidden=this.value!=='launch';$('targetKeyField').hidden=this.value!=='key';$('screenOffNote').hidden=this.value!=='screenoff';$('blockNote').hidden=this.value!=='none';$('ruleWhenField').hidden=this.value==='none';if(this.value==='none')$('ruleWhen').value=''};
$('saveRule').onclick=function(){var code=$('inputCode').value,kind=$('ruleAction').value,sends=kind==='key',off=kind==='screenoff',none=kind==='none',id=none?'none':off?'screenoff':sends?$('targetKey').value:$('targetApp').value;if(!KEY_CODE_RE.test(code)||+code>767||!id){say('Enter a key code from 0 to 767 and select '+(sends?'a key to send.':'an app.'));return}code=String(+code);var press=pressChoice();if(press!=='physical')return saveGesture(code,press,kind,id,this);var held=reservedKeys.filter(function(k){return k.code===code})[0];if(held&&!confirm('Key '+code+' ('+held.label+') is used by Vetro UI ('+held.name+'). Vetro UI comes first: this shortcut will not run while the '+held.name.toLowerCase()+' is on. Save it anyway?'))return;var tkey=remapTuner?UI_TUNER_KEYS.filter(function(k){return k.code===code})[0]:null;if(tkey&&!confirm('Key '+code+' is '+tkey.label+' for Vetro’s live TV. With this shortcut the key '+(none?'does nothing':off?'turns the screen off':sends?'sends '+SEND_KEY_LABELS[id]:'opens the app')+' and never reaches the tuner. Save it anyway?'))return;var next=rules.filter(function(r){return !(r.trigger.type==='physical'&&r.trigger.value===code)});next.push({id:'physical_'+code,enabled:true,trigger:{type:'physical',value:code},actions:[none?{type:'none'}:off?{type:'screenoff'}:sends?{type:'key',key:id}:{type:'launch',appId:id}].concat(!none&&$('ruleWhen').value?[{type:'when',screen:$('ruleWhen').value}]:[])});return saveRuleSet(next,'Save shortcut',this)};
function policy(mode,device){return runUiOperation('rules',mode==='off'?'Stop interception':mode==='observe'?'Listen to remote':'Remote interception','Physical remote',mode==='observe'?$('observe'):$('filter'),function(mark){return api('/input',{device:device||$('device').value,mode:mode}).then(function(d){var p=d.status&&d.status.policy;if(!p||p.mode!==mode)throw Error('Remote mode not confirmed');lastSeq=0;pollInput();return {state:mode!=='off'&&(!p.connected||d.status.error)?'warning':'success',resultLabel:'Checked on the TV',message:mode==='off'?'Interception stopped. Remote keys work normally.':!p.connected?'Mode requested. Check the device connection before testing keys.':d.status.error?'Connected, but some remotes failed: '+d.status.error:mode==='observe'?'Listening. Keys work normally. Press a remote key to test.':'Interception on. Test a saved shortcut. This setting survives a restart.'}})})}
// Stopping capture returns to the saved choice: mode off would also save interception as off.
function listenStopBody(){var pref=inputPreferenceState;return pref&&pref.enabled&&(pref.node||pref.device)?{device:pref.node||pref.device,mode:'filter'}:{device:$('device').value,mode:'off'}}
$('observe').onclick=function(){if(!inputListening)return policy('observe');var b=listenStopBody();return policy(b.mode,b.device)};$('filter').onchange=function(){if(!this.checked&&reservedKeys.some(function(k){return k.live})&&!confirm('The volume bar or the 123 pad of Vetro UI use the remote interception. Without it Vol, Mute and 123 go back to Samsung’s own bar and pad. Turn it off anyway?')){this.checked=true;return}return policy(this.checked?'filter':'off').then(function(){return pollInput()})};
// Listening pauses the remote interception (and with it Vetro UI's Volume bar and 123 pad): it ends by itself after LIVE_MS, and when the page goes away.
var polling=false,inputListening=false,inputPreferenceState=null,listenSince=0;function pollInput(){if(polling)return;polling=true;return api('/input').then(function(d){var value=$('device').value, options=d.devices.filter(function(x){return x.selectable});if(options.map(function(x){return x.node}).join('|')!==lastDevice){lastDevice=options.map(function(x){return x.node}).join('|');$('device').innerHTML=options.length?'<option value="auto">Detect automatically (listen only)</option>'+options.map(function(x){return '<option value="'+esc(x.node)+'">'+esc(x.name)+' · '+esc(x.node)+'</option>'}).join(''):'<option value="">No compatible device</option>';if(options.some(function(x){return x.node===value}))$('device').value=value}var p=d.status.policy;inputListening=p.mode==='observe';listenSince=inputListening?listenSince||Date.now():0;inputPreferenceState=d.status.preference||null;$('observe').textContent=inputListening?'Stop listening':'Start listening';if(!uiOperationBusy.rules)$('filter').checked=d.status.preference?d.status.preference.enabled:p.mode==='filter';if(p.node&&options.some(function(x){return x.node===p.node}))$('device').value=p.node;$('inputStatus').textContent=d.error||d.status.error|| (p.mode==='off'?(d.status.preference&&d.status.preference.enabled?'Interception enabled · waiting for remote':'Interception off'):(p.mode==='observe'?'Listening':'Interception')+' · '+(p.device==='all'?'all remotes'+(p.nodes&&p.nodes.length?' ('+p.nodes.length+(p.nodes.length===1?' input)':' inputs)'):''):p.device)+(p.connected?' · connected':' · connecting…'));var down=d.status.events.filter(function(e){return e.action==='down'}), event=down[down.length-1];if(event&&event.node+':'+event.sequence!==lastSeq){lastSeq=event.node+':'+event.sequence;$('device').value=event.node;$('keyEvent').textContent=(event.key||'Key')+' · '+event.code;$('keyEvent').className='has-key';$('inputCode').value=event.code;syncPress()}}).catch(function(e){$('inputStatus').textContent=e.message}).finally(function(){polling=false})}
function k(key){api('/control',{key:key}).catch(function(e){say(e.message)})}
// The sidebar says something only when something is wrong: nothing while root is connected or on an app-only install.
// blocked: the TV's firmware refuses the way Vetro gets root (1722.x, 1740.x), so "Root not connected" would suggest it may still come.
// blocked is 'unsupported' when the firmware has no route at all, 'failed' when a route was tried and lost.
function setConnection(on,rootExpected,blocked){var c=$('connection');c.textContent=on||rootExpected===false?'':blocked==='unsupported'?'Root not supported on this firmware':blocked==='failed'?'Root failed on this TV':rootExpected?'Root not connected':'Service not reachable';c.hidden=!c.textContent}
// Whether this TV needs the companion TPK at all, and what to do about it: the chip says only that root is off, which leaves
// the one question the reports keep asking (does this firmware need the package?) to a guess. The prose is set as text, so a
// firmware string cannot become markup; the steps are fixed HTML that never holds a TV value.
function renderRootNote(d){
 var note=$('rootNote'),title=$('rootNoteTitle'),body=$('rootNoteText'),steps=$('rootNoteSteps');
 if(!note||!title||!body||!steps)return;
 var connected=!!(d&&d.agent&&d.agent.connected),root=(d&&d.rooting)||{},det=(d&&d.rootBackendDetection)||{},companion=(d&&d.companion)||{};
 var installed=companion.installed===true?true:companion.installed===false?false:null;
 var backend=root.backend||null,code=root.failure&&root.failure.code?String(root.failure.code):null,declined=det.declined||null,tizen=det.platformVersion?String(det.platformVersion):null;
 function show(cls,heading,text,list){
  note.className='panel root-note '+cls;title.textContent=heading;body.textContent=text;
  steps.innerHTML=list&&list.length?'<ol>'+list.map(function(x){return '<li>'+x+'</li>'}).join('')+'</ol>':'';note.hidden=false;
 }
 var open=['Open <strong>Vetro Root Companion</strong> on the TV and leave it open: its screen says what happened, and it serves one file with everything in it.',
  'Only if its screen says COLD REBOOT REQUIRED: unplug the TV from the wall for 10 seconds. A normal restart is not enough.',
  'Open Vetro and wait a minute. If this card is still yellow, send the report: About, then Add your TV.'];
 var install=['Open Apps2Samsung, search for <strong>Vetro Root Companion</strong> and download and install it from the catalog. Apps2Samsung handles the certificate, signing and installation.'].concat(open);
 var installOrOpen=['If it is not installed, open Apps2Samsung, search for <strong>Vetro Root Companion</strong> and download and install it from the catalog. If it is already installed, skip this step. Apps2Samsung handles the certificate, signing and installation.'].concat(open);
 var failure=['Open <strong>Vetro Root Companion</strong> on the TV and read the line under NEXT: it names the step that stopped.',
  'Download the file from that same screen, while it is open: it is called <code>bundle.zip</code>, and the <code>[!!]</code> line carries the reason.',
  'Send it to Vetro: About, then Add your TV (or the Discord link there). The file also carries the firmware, the mapping attempts and the firmware key.'];
 var routeSteps=['Turn Developer Mode on (Apps &gt; 12345) and set Host PC IP to the address of this dashboard.','Open Vetro and wait for Root: connected.','If it stays off, download the diagnostics and send them: About, then Add your TV. The Platform section names the stage that failed.'];
 var companionName=companion.label?String(companion.label):(companion.variant==='restore'?'Vetro Root Companion Restore':'Vetro Root Companion');
 var seen=companion.stale?'The last TV inventory saw '+companionName+' installed':companionName+' is installed';
 var noReinstall=companion.stale?'If it is still installed, do not install it again.':'Do not install it again.';
 if(d&&d.mode==='app-only'){note.hidden=true;return}
 if(backend==='physmap'){
  if(connected&&companion.variant==='restore')return show('ok','Root: connected; Restore is not the install Companion','Root is connected. '+(companion.stale?'The last app inventory identified':'The TV app inventory identifies')+' '+companionName+', not the install Companion. No further install is needed while root is connected.');
  if(connected&&installed===true)return show('ok','Root: active through the companion TPK','The companion route has a connected uid 0 agent. This TV needs no further install.');
  if(connected)return show('ok','Root: active through the companion route','The companion route has a connected uid 0 agent. The package variant is not confirmed; no further install is needed while root is connected.');
  if(installed===true){
   if(code)return show('need',companion.stale?'Root: Companion root is not connected':'Root: Companion is installed, but root is not connected',seen+'. '+noReinstall+' Last failure: '+code+'. Its own screen says which step stopped; the report is what we need.',failure);
   return show('need',companion.stale?'Root: waiting for Vetro Root Companion':'Root: Companion is installed, waiting for it',seen+', but its agent is not connected yet. '+noReinstall+' Open it and follow NEXT; a cold reboot is needed only when that screen explicitly asks for it.',open);
  }
  if(code)return show('need','Root: the companion route did not connect',
   'Vetro selected Vetro Root Companion, but '+(companion.variant==='restore'?'the TV app inventory identifies '+companionName+', not the install Companion':'the current package inventory has not confirmed it is installed')+'. If you already installed the install Companion, open it and read NEXT; otherwise use Apps2Samsung. Last failure: '+code+'.',
   ['If it is not installed, open Apps2Samsung, search for <strong>Vetro Root Companion</strong> and download and install it from the catalog. If it is already installed, skip this step.'].concat(failure));
  if(installed===false)return show('need','Root: this TV needs Vetro Root Companion',
   'This firmware has no SDB route, so root comes from Vetro Root Companion'+(tizen?' (Tizen '+tizen+')':'')+'. '+(companion.variant==='restore'?'The TV app inventory identifies '+companionName+', not the install Companion.':'The current package inventory does not show it.')+' The service can only wait for it.',install);
  return show('need','Root: this TV needs Vetro Root Companion',
   'This firmware has no SDB route, so root comes from Vetro Root Companion'+(tizen?' (Tizen '+tizen+')':'')+'. '+(companion.variant==='restore'?'The last app inventory identified '+companionName+', not the install Companion. If the install Companion is absent, install it from Apps2Samsung; do not use Restore for root.':'If it is already installed, open it; otherwise install it from Apps2Samsung.')+' The service is waiting for its agent.',installOrOpen);
 }
 if(backend==='vddebugmenu'||backend==='sdb-archive'){
  var debug=backend==='vddebugmenu',route=debug?'debug menu':'SDB';
  if(installed===true){
   // This route never reads the companion package: root comes from SDB or the debug menu, and the package changes nothing
   // here. So an install of it is not a step to take and not evidence to read: the card ignores it and says to remove it,
   // which is the instruction it was missing. The removal is the TV's own: the package is not removed from inside Vetro.
   // The steps name the app in prose only, so no TV value reaches the fixed markup.
   var removeSteps=['On the TV, open <strong>Apps</strong>, go to the settings icon of the Apps screen, select the Companion app and choose <strong>Delete</strong>. Menu names vary by model and year.',
    'If that menu does not offer Delete, use <strong>Apps2Samsung</strong>: its desktop and Android apps list the installed apps and can remove them from there.',
    'Open Vetro again. The Companion plays no part in this route, so root works the same with it gone.'],
    removal=companion.stale?'If it is still on the TV, it can be removed':'It can be removed';
   if(connected)return show('ok','Root: connected; Companion is not needed','Root is connected through the '+route+' route, which does not use Vetro Root Companion. '+seen+'. '+removal+' from the TV’s Apps screen, and root stays as it is.');
   return show('need','Root: Companion is not needed on the '+route+' route',
    (companion.stale?'The last TV inventory saw '+companionName+' installed':'The app inventory shows '+companionName+' installed')+', but this TV does not need it: root on this TV comes from the '+route+' route, which ignores the package.'+(code?' Last failure: '+code+'.':'')+(companion.stale?' If it is still on the TV, remove it with the steps below, then fix the route.':' Remove it with the steps below, then fix the route.'),
    removeSteps.concat(routeSteps));
  }
  if(connected)return show('ok','Root: active through the '+route,debug?'No TPK on this firmware: the debug menu started the agent.':'No TPK on this firmware: the agent was started over SDB.');
  var why=debug?(declined==='platform-unknown'?'The Tizen version could not be read, and Vetro does not try that menu on a guess.'
   :declined==='platform-outside-window'?'The Tizen version is outside 6 to 9, the range where that menu exists.'
   :declined==='not-archive'?'The debug menu is not the fallback of the backend in use.'
   :declined==='already-tried'?'The debug menu was tried once already in this session.':'This firmware uses the debug-menu route, so there is no package to install.')
   :'This firmware uses the SDB route, so there is no package to install.';
  return show('need','Root: no TPK on this firmware, '+route+' is used here',why+(code?' Last failure: '+code+'.':''),routeSteps);
 }
 if(installed===true){
  if(connected)return show('ok','Root: connected; no Companion install needed','Root is connected. '+seen+'. No further install is needed; the route used for this connection is not identified.');
  return show('need',companion.stale?'Root: route unknown; Companion was previously seen':'Root: route unknown; Companion is already installed',seen+'. Vetro cannot yet identify the root route. '+(companion.stale?'If it is still installed, do not reinstall Companion while it checks.':'Do not reinstall Companion while it checks.')+' Download the diagnostics and send them: About, then Add your TV.',['Open Vetro and wait for the root route to be identified.','Download the diagnostics and send them: About, then Add your TV.']);
 }
 note.hidden=true;
}
// The status read and the slow refresh of this note share one path, so the card cannot disagree with the chip.
function applyStatus(d){setConnection(!!(d&&d.agent&&d.agent.connected),!!d&&d.mode!=='app-only',!!d&&(d.rooting&&d.rooting.failure&&d.rooting.failure.code?(String(d.rooting.failure.code)==='platformUnsupported'?'unsupported':(String(d.rooting.phase||'')==='retrying'?null:'failed')):null));if(d&&d.app&&d.app.version)$('appVersion').textContent='Vetro '+d.app.version;renderRootNote(d)}
var statusRead=api('/status').then(function(d){applyStatus(d);
 // Whether the root agent is up: the Quick settings wins need it (without it /wins answers 503), and the firmware card then says what still works.
 quickData.root=!!(d.agent&&d.agent.connected);if(!quickData.root)renderQuick()}).catch(function(){setConnection(false)});
// Keep reading while the card is visible: a green card can become yellow when an agent disconnects.
setInterval(function(){var n=$('rootNote');if(document.hidden||!n||n.hidden)return;api('/status').then(applyStatus).catch(function(){})},20000);

var categories={user:'User apps',media:'Media',ads:'Advertising / viewing recognition',privacy:'Privacy',voice:'Voice assistants',connectivity:'Connectivity',hotel:'Hotel / retail',system:'System',protected:'Protected',other:'Other'};
var origins={installed:'Installed',preinstalled:'Preinstalled',system:'System',unknown:'Unknown'};
var areaLabels=${JSON.stringify(require('./app-catalog.js').AREAS)},roleLabels=${JSON.stringify(Object.assign({},require('./app-catalog.js').ROLES,{unused:''}))},roleFilter='all';
var processesByApp=new Map(),processData=null,processAt=0,sampleFetching=false,sampleFailedAt=0;var inventoryNeedsRefresh=false;var currentPanel='quick',liveUntil=0,liveData=null,histCpu=[],histRam=[],monitorBusy=false,bootData=null,bootMode='apps';
var titles={vetroui:['Vetro UI','The launcher, live TV and on-screen displays that Vetro draws on the TV.'],plugins:['Vetro Shards','Plugins written by other people. They run on your TV with Vetro’s own access.'],quick:['Quick settings','Privacy, background services and maintenance.'],actions:['Session history','Changes made in this session.'],mqtt:['Home Assistant','The TV in Home Assistant, through an MQTT broker.'],tvsettings:['Settings and controls','Picture, sound, network and privacy values, device information and remote keys.'],dns:['DNS blocking','Blocks domains without changing DNS servers.'],dashboard:['Resource monitor','Resource usage. Live updates run for 2 minutes.'],processes:['Processes','Refreshed every 10 seconds during live updates.'],apps:['Apps and processes','Apps, running processes and what starts with the TV.'],startup:['Startup','Startup flags and system services.'],remote:['Remapper','Make a remote button open an app or press another key.']};
Object.keys(titles).forEach(function(k){titles[k]=titles[k].map(t)});
var numberFormats=[];
function number(n,d){
 if(n==null||!isFinite(n))return '—';
 var digits=d==null?1:d;
 if(typeof n!=='number'||typeof Intl==='undefined'||!Intl.NumberFormat)return n.toLocaleString('en-GB',{maximumFractionDigits:digits});
 if(!numberFormats[digits])numberFormats[digits]=new Intl.NumberFormat('en-GB',{maximumFractionDigits:digits});
 return numberFormats[digits].format(n);
}
function memory(n){return n==null?'—':n>=1073741824?number(n/1073741824,2)+' GiB':number(n/1048576,0)+' MiB'}
function rate(n){return n==null?'—':n>=1048576?number(n/1048576,1)+' MiB/s':number(n/1024,0)+' KiB/s'}
function tag(s,good){return '<span class="tag '+(good?'good':'')+'">'+esc(s)+'</span>'}
var groupApps=${groupApps.toString()},expandedApps={},expandedBoot={};
function setProcessSample(sample){
 processData=sample;processAt=Date.now();processesByApp.clear();
 sample.processes.forEach(function(proc,index){
  var id=proc.appId;
  if(!processesByApp.has(id))processesByApp.set(id,[]);
  processesByApp.get(id).push(index);
 });
}
function usage(members){
 if(!processData||Date.now()-processAt>=30000)return {known:false,count:0,cpu:null,rss:null};
 var matches=[];
 if(members.length===1)matches=processesByApp.get(members[0].appId)||[];
 else {
  new Set(members.map(function(app){return app.appId})).forEach(function(id){
   var indices=processesByApp.get(id);
   if(indices)indices.forEach(function(index){matches.push(index)});
  });
  matches.sort(function(left,right){return left-right});
 }
 var cpu=null,rss=0;
 matches.forEach(function(index){
  var proc=processData.processes[index];
  if(proc.cpuPercent!=null)cpu=(cpu||0)+proc.cpuPercent;
  rss+=proc.rssBytes||0;
 });
 return {known:true,count:matches.length,cpu:cpu,rss:rss};
}
function useCells(stats){return '<td class="numeric proc-col">'+(stats.count&&stats.cpu!=null?number(stats.cpu)+'%':'—')+'</td><td class="numeric proc-col">'+(stats.count?memory(stats.rss):'—')+'</td>';}
function flagState(members,field){var on=members.filter(function(a){return a[field]===true}).length,off=members.filter(function(a){return a[field]===false}).length;return on===members.length?'On':off===members.length?'Off':on+off<members.length?'Unknown':'Mixed';}
function groupTag(g){var state=flagState(g.members,'disabled');return state==='On'?'Disabled':state==='Off'?'Enabled':state;}
function mixedCount(members,field){if(flagState(members,field)!=='Mixed')return '';var on=members.filter(function(a){return a[field]===true}).length;return '<small class="running-note"> '+on+' of '+members.length+' on</small>'}
function stateTag(text,kind){var title=MIXED_RE.test(text)?'Components have different states. Expand the row to inspect each one.':UNKNOWN_RE.test(text)?'Not available in the latest verified data.':'';return '<span class="tag '+kind+'"'+(title?' title="'+title+'"':'')+'>'+esc(text)+'</span>';}
function runtimeTag(stats){return stateTag(!stats.known?'Unknown':stats.count?'Running · '+stats.count:'Not running',stats.known&&stats.count?'running':'off');}
function startupText(members){var parts=[];[['onboot','Boot'],['autorestart','Restart']].forEach(function(f){var s=flagState(members,f[0]);if(s==='On')parts.push(f[1]);else if(s==='Mixed')parts.push(f[1]+' (some)');else if(s==='Unknown')parts.push('<span class="muted" title="Not available in the latest verified data.">'+f[1]+' ?</span>');});return parts.length?'<span class="startup-flags">'+parts.join(' · ')+'</span>':'<span class="muted" title="No startup settings are on. Firmware or dependencies can still start the app.">—</span>';}
function roleOf(members){var order=['tracking','optional','keep'],roles=members.map(function(a){return a.role}).filter(Boolean);for(var i=0;i<order.length;i++)if(roles.indexOf(order[i])>=0)return order[i];return null;}
function roleChip(role){return role&&role!=='unused'?'<span class="role role-'+role+'">'+esc(roleLabels[role])+'</span>':'<span class="muted">—</span>';}
function appStateCells(g){var enabled=groupTag(g),u=usage(g.members);return '<td>'+roleChip(roleOf(g.members))+'</td><td>'+stateTag(enabled,enabled==='Mixed'?'mixed':enabled==='Enabled'?'good':'off')+(u.known?'<small class="running-note'+(u.count?'':' off')+'">'+(u.count?'Running · '+u.count:'Not running')+'</small>':'')+'</td><td>'+startupText(g.members)+'</td>'+useCells(u);}
function uniqueText(g,field,labels){var out=[];g.members.forEach(function(a){var v=labels?(labels[a[field]]||'Unknown'):a[field]||'—';if(out.indexOf(v)<0)out.push(v)});if(field==='category'&&out.length>1)out=out.filter(function(v){return v!==categories.other});return out.join(' / ');}
function groupName(g,expanded,duplicate){var more=g.members.length>1,purpose=(g.members.filter(function(a){return a.purpose})[0]||{}).purpose;return '<div class="app-name">'+icon(g.primary)+'<button '+(more?'data-group="'+esc(g.key)+'" aria-expanded="'+!!expanded+'"':'data-app="'+esc(g.primary.appId)+'"')+'>'+(more?'<span class="caret" aria-hidden="true">'+(expanded?'▾':'▸')+'</span>':'')+esc(g.name)+(duplicate?' <span class="muted">· '+esc(g.packages[0])+'</span>':'')+(purpose?'<span class="purpose">'+esc(purpose)+'</span>':'')+'<span class="mobile-role">'+roleChip(roleOf(g.members))+'</span>'+'<small>'+esc(g.packages.length===1?g.packages[0]:g.packages.length+' packages')+(more?' · '+g.members.length+' components':'')+' · '+esc(uniqueText(g,'area',areaLabels))+'</small></button></div>';}
// Tells, in the Startup section, that a Quick settings switch covers this component and what it does to the two flags.
function quickNote(a){var g=quickGroups.filter(function(x){var s=quickState(x,inventory);return s.installed.indexOf(a.appId)>=0&&(s.status==='off'||s.status==='partial'||s.disabled.indexOf(a.appId)>=0)});if(!g.length)return '';var names=g.map(function(x){return groupTitles[x.id]||x.label}).filter(function(n,i,all){return all.indexOf(n)===i});return '<p class="notice">Covered by Quick settings: '+esc(names.join(', '))+'. Turning on a switch disables this component and clears Start at boot and Restart automatically. Turning it off restores both settings.'+(a.disabled&&(a.onboot||a.autorestart)?' This component is disabled but still has a startup flag, so the switch is partly done.':'')+'</p>';}
function componentRow(a,boot){return '<tr class="component-row '+(a.disabled===true?'disabled-row':'')+'"><td><button data-app="'+esc(a.appId)+'">'+esc(a.name||a.appId)+'<small>'+esc(a.appId)+'</small><small>'+esc(areaLabels[a.area]||'Other')+' · '+esc(origins[a.origin]||'Unknown')+' · '+esc(a.version)+'</small></button></td>'+(boot?'<td>'+stateTag(flagState([a],'onboot'),a.onboot===true?'good':'off')+'</td><td>'+stateTag(flagState([a],'autorestart'),a.autorestart===true?'good':'off')+'</td><td>'+stateTag(groupTag({members:[a]}),a.disabled===false?'good':'off')+'</td>':appStateCells({members:[a]}))+'</tr>';}
// A section is written only when its markup differs from what was last written there, so a background read that changes
// nothing keeps focus, open <details> and the pictures as they are. The comparison is with the string written, not with
// box.innerHTML (the browser rewrites that, and reading it serialises the whole section). Another write (textContent, a
// plain innerHTML) changes firstChild, and a click on a control or a change inside the section marks it, so the next render
// writes again: a switch the user moved is always redrawn from the state.
function paint(box,html){
 if(!box)return false;
 if(box.vetroHtml===html&&box.vetroFirst===box.firstChild)return false;
 box.innerHTML=html;box.vetroHtml=html;box.vetroFirst=box.firstChild;return true;
}
function releaseRows(box){
 if(!box||!box.vetroFirst)return;
 if(box.firstChild===box.vetroFirst){
  if(box.replaceChildren)box.replaceChildren();else box.innerHTML='';
 }
 box.vetroFirst=box.vetroHtml=box.vetroParts=null;
}
function unpaint(e){
 var t=e.target;if(!t||e.type==='click'&&!(t.closest&&t.closest('button,input,select,textarea,label,a')))return;   // opening a <details> is not a change
 for(var n=t;n;n=n.parentNode)if(n.vetroHtml!=null)n.vetroHtml=null;
}
['click','change','input'].forEach(function(type){document.addEventListener(type,unpaint,true)});
function replaceControls(box,html,attributes,write){
 var active=document.activeElement,key=null,attribute=null;
 if(active&&box.contains&&box.contains(active))attributes.some(function(a){var v=active.getAttribute(a);if(v===null)return false;attribute=a;key=v;return true});
 var changed=(write||paint)(box,html);
 if(attribute&&document.activeElement!==active){
  var replacement=[].slice.call(box.querySelectorAll('['+attribute+']')).filter(function(n){return n.getAttribute(attribute)===key})[0];
  if(box.hidden)$('pageHeading').focus();
  else (replacement||box.querySelector('[aria-selected="true"],[aria-pressed="true"]')||$('pageHeading')).focus({preventScroll:true});
 }
 return changed;
}
// The app table, one entry per row. A live sample changes the CPU and memory of a few rows: only those rows are written
// again, so the others keep their nodes and pictures. The whole table is written as before when the rows are not the
// ones last written one for one (another count, a group opened, a write from elsewhere, a control the user touched) or
// when most of them changed. The rows are kept instead of the joined markup (vetroHtml only marks the table as written),
// so the table's text is held once.
function paintRows(box,parts,attributes){
 var old=box.vetroParts,rows=box.rows;
 return replaceControls(box,null,attributes,function(){
  var intact=!!old&&box.vetroHtml!=null&&box.vetroFirst===box.firstChild&&old.length===parts.length,diff=[],i,done=false;
  if(intact){for(i=0;i<parts.length;i++)if(parts[i]!==old[i])diff.push(i);if(!diff.length)return false}
  if(intact&&rows&&rows.length===parts.length&&diff.length*2<=parts.length&&box.ownerDocument){
   var made=box.ownerDocument.createElement('tbody'),stale=diff.map(function(n){return rows[n]}),fresh;
   made.innerHTML=diff.map(function(n){return parts[n]}).join('');   // one parse for every changed row
   fresh=[].slice.call(made.rows);
   if(fresh.length===diff.length){stale.forEach(function(row,k){box.replaceChild(fresh[k],row)});done=true}
  }
  if(!done)box.innerHTML=parts.join('');
  box.vetroHtml='rows';box.vetroFirst=box.firstChild;box.vetroParts=parts;return true;
 });
}
// 'Running' and 'Not running' need a process sample. Without live updates there is none, so one is read now.
function ensureSample(){if(sampleFetching||monitorBusy||Date.now()-sampleFailedAt<15000)return;sampleFetching=true;$('impactResult').textContent='Reading which apps are running…';api('/monitor').then(function(d){sampleFetching=false;$('impactResult').textContent='';drawMonitor(d)}).catch(function(e){sampleFetching=false;sampleFailedAt=Date.now();$('impactResult').textContent='Could not read the running apps: '+e.message})}
function render(){
 var query=$('search').value.toLowerCase(),area=$('category').value||'all',status=$('appStatus').value||'all';
 var all=groupApps(inventory),sampled=!!processData&&Date.now()-processAt<30000;
 if((status==='running'||status==='stopped')&&!sampled)ensureSample();
 var counts={all:0},names=Object.create(null);
 var rows=all.filter(function(group){
  var matches=group.members.filter(function(app){
   if(area!=='all'&&app.area!==area)return false;
   if(query&&((group.name||'')+' '+(app.name||'')+' '+app.appId+' '+app.packageId+' '+(app.purpose||'')).toLowerCase().indexOf(query)<0)return false;
   if(status==='running'||status==='stopped')return sampled&&processesByApp.has(app.appId)===(status==='running');
   return status==='all'||status==='visible'&&app.show||status==='disabled'&&app.disabled===true||status==='enabled'&&app.disabled===false||status==='unknown'&&app.disabled==null;
  });
  if(!matches.length)return false;
  counts.all++;
  var role=roleOf(matches);
  if(role)counts[role]=(counts[role]||0)+1;
  if(roleFilter!=='all'&&!matches.some(function(app){return app.role===roleFilter}))return false;
  names[group.name]=(names[group.name]||0)+1;
  return true;
 });
 replaceControls($('roleFilters'),['all','tracking','optional','keep'].map(function(r){return '<button data-role="'+r+'" aria-pressed="'+(roleFilter===r)+'">'+(r==='all'?'All':esc(roleLabels[r]))+' <span>'+(counts[r]||0)+'</span></button>'}).join(''),['data-role']);
 $('appTable').className='app-table'+(sampled?'':' no-sample');
 paintRows($('appGrid'),rows.map(function(g){return '<tr class="'+(g.members.every(function(a){return a.disabled})?'disabled-row':'')+'"><td>'+groupName(g,expandedApps[g.key],names[g.name]>1)+'</td>'+appStateCells(g)+'</tr>'+(expandedApps[g.key]&&g.members.length>1?g.members.map(function(a){return componentRow(a,false)}).join(''):'')}),['data-group','data-app']);
 $('empty').hidden=rows.length!==0;$('appCount').textContent=rows.length+' / '+all.length+' entries · '+inventory.length+' components';
}
$('appGrid').onclick=function(e){var g=e.target.closest('[data-group]'),a=e.target.closest('[data-app]');if(g){expandedApps[g.dataset.group]=!expandedApps[g.dataset.group];render()}else if(a)detail(a.dataset.app)};

$('roleFilters').onclick=function(e){var b=e.target.closest('[data-role]');if(!b)return;roleFilter=b.dataset.role;render();};$('appStatus').onchange=render;
function switchPanel(name){if(name==='dock'||name==='tuner'||name==='osd'){var sub=name==='dock'?'launcher':name;switchPanel('vetroui');return showUiTab(sub)}var previousFocus=document.activeElement;if(currentPanel==='remote'&&name!=='remote'&&inputListening&&!uiOperationBusy.rules)$('observe').onclick();if(currentPanel==='plugins'&&name!=='plugins'&&pluginView)showPluginTab(null);currentPanel=name;document.querySelectorAll('[data-tab]').forEach(function(b){b.setAttribute('aria-current',b.dataset.tab===(['apps','processes','startup'].indexOf(name)>=0?'apps':name)?'page':'false')});Object.keys(titles).forEach(function(k){$(k).hidden=k!==name});var debloatPanel=['apps','processes','startup'].indexOf(name)>=0;$('debloatModes').hidden=!debloatPanel;document.querySelectorAll('[data-mode]').forEach(function(b){b.setAttribute('aria-pressed',b.dataset.mode===name?'true':'false')});$('pageTitle').textContent=debloatPanel?titles.apps[0]:titles[name][0];$('pageSubtitle').textContent=titles[name][1];$('pageTag').hidden=name!=='vetroui';$('shardLinks').hidden=name!=='plugins';$('shardNotice').hidden=name!=='plugins'||!!pluginView;$('liveToggle').hidden=name!=='dashboard'&&name!=='processes'&&name!=='apps';$('sampleStatus').hidden=name!=='dashboard'&&name!=='processes'&&name!=='apps';if(name==='processes')renderProcesses();if(name==='startup')loadStartup();if(name==='dns')loadDns();if(name==='remote'){pollInput();loadRules();loadInputChoices();}if(name==='quick')loadQuick();if(name==='vetroui')loadVetroUi();if(name==='plugins')loadPlugins().then(function(){if(!registryChecked){registryChecked=true;loadRegistry()}});if(name==='tvsettings')loadTVSettings();if(name==='mqtt'){loadMqtt();loadRules();loadInputChoices();$('mqttTarget').innerHTML=$('targetApp').innerHTML;}if(name==='dashboard'||name==='processes'||name==='apps')pollMonitor();if(name==='apps'&&appsState.state!=='error')render();if(name==='plugins'&&pluginView){var pp=pluginPages().filter(function(q){return q.id===pluginView})[0];if(pp)$('pageSubtitle').textContent=pp.name+' · Shard (plugin)'}if(previousFocus&&previousFocus.closest('section[hidden]'))$('pageHeading').focus()
 if(!debloatPanel){releaseRows($('appGrid'));releaseRows($('processRows'))}
}
$('downloadDiagnostics').onclick=function(){
 var button=this;
 if(button.disabled)return;
 button.disabled=true;
 var kh=$('diagKeyHash').checked,kr=$('diagKeyRaw').checked,kf=$('diagFull').checked,more=$('diagComponents').checked,q=[];
 var sensitive=kr||kf,status=$('diagnosticStatus');
 if(more)q.push('components=1');
 if(kh)q.push('keyhash=1');
 if(kr)q.push('keyraw=1');
 if(kf)q.push('full=1');
 status.textContent='Collecting report data (up to two minutes)…';
 function save(data,name){
  var url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\\n'],{type:'application/json'})),a=document.createElement('a');
  a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
  setTimeout(function(){URL.revokeObjectURL(url)},60000);
 }
 // Check the base64 structure and byte counts without decoding a second copy of the report.
 // Only the offline reader can authenticate it.
 function bytes(s){
  if(typeof s!=='string'||!s.length||s.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(s))return 0;
  return s.length/4*3-(s.slice(-2)==='=='?2:s.slice(-1)==='='?1:0);
 }
 function unexpected(){throw Error('Unexpected diagnostic response. No file was saved.')}
 fetch('/diagnostics/download'+(q.length?'?'+q.join('&'):''),{cache:'no-store',credentials:'same-origin'}).then(function(r){
  if(!r.ok)throw Error('Download failed. No file was saved.');
  return r.json();
 }).then(function(d){
  if(!d||typeof d!=='object')unexpected();
  if(sensitive){
   var size=bytes(d.data);
   if(d.v!==2||typeof d.alg!=='string'||!/^RSA-OAEP-(SHA1|SHA256)\\+AES-256-CBC\\+HMAC-SHA256$/.test(d.alg)||
      bytes(d.k)!==512||bytes(d.iv)!==16||bytes(d.mac)!==32||!size||size%16)unexpected();
   save({v:2,alg:d.alg,k:d.k,iv:d.iv,data:d.data,mac:d.mac},'vetro-diagnostics.enc.json');
   status.textContent='Report ready, encrypted for the developer only. Nothing was uploaded.';
   return;
  }
  if(d.v!==undefined||d.format!=='vetro-diagnostics'||d.schemaVersion!==1||!d.sections||
     typeof d.sections!=='object'||Array.isArray(d.sections)||(d.privacy&&d.privacy.policy!=='allowlist-v1'))unexpected();
  var section=d.sections.firmwareKey,key=section&&section.data;
  if(key&&(!kh||key.hex!==undefined||key.keyHex!==undefined||key.keyHexMd5!==undefined))unexpected();
  var names=Object.keys(d.sections).filter(function(k){return d.sections[k].reason!=='not-requested'});
  var ok=names.filter(function(k){return d.sections[k].status==='ok'}).length;
  save(d,'vetro-diagnostics.json');
  status.textContent='Report ready: '+ok+' / '+names.length+' sections.'+(ok<names.length?' Missing sections are marked in the file.':'')+' Nothing was uploaded.';
 }).catch(function(){status.textContent='Download failed. No file was saved.'}).finally(function(){
  $('diagKeyHash').checked=false;$('diagKeyRaw').checked=false;$('diagFull').checked=false;
  button.disabled=false;
 });
};
function compactNavigation(){return typeof matchMedia==='function'?matchMedia('(max-width:620px), (max-width:1000px) and (max-height:500px) and (pointer:coarse)').matches:innerWidth<=620}
function navOpen(){return document.body.classList.contains('nav-open')}
function setNav(open){
 var side=$('sidebar');
 if(open&&!$('detail').hidden)closeDetail();
 document.body.classList.toggle('nav-open',open);$('menuBtn').setAttribute('aria-expanded',open?'true':'false');
 if(open){side.setAttribute('role','dialog');side.setAttribute('aria-modal','true');side.setAttribute('aria-label','Navigation')}
 else{side.removeAttribute('role');side.removeAttribute('aria-modal');side.removeAttribute('aria-label')}
 syncOverlayBackground();
 var target=open?side.querySelector('[aria-current="page"]'):compactNavigation()?$('menuBtn'):side.querySelector('[aria-current="page"]');
 if(target)target.focus();
}
$('menuBtn').onclick=function(){setNav(!navOpen())};$('closeMenu').onclick=$('scrim').onclick=function(){setNav(false)};
document.addEventListener('keydown',function(e){if(!navOpen())return;if(e.key==='Escape'){e.preventDefault();setNav(false);return}containFocus($('sidebar'),e)});
if(typeof window!=='undefined')window.addEventListener('resize',function(){if(!compactNavigation()&&navOpen())setNav(false)});
document.querySelectorAll('[data-tab]').forEach(function(b){b.onclick=function(){switchPanel(b.dataset.tab);window.scrollTo(0,0);if(navOpen())setNav(false)}});document.querySelectorAll('[data-open]').forEach(function(b){b.onclick=function(){switchPanel(b.dataset.open)}});
function spark(values,max){var v=values.filter(function(n){return n!=null}),scale=max||Math.max.apply(Math,v.concat([1]));var pts=values.map(function(n,i){return n==null?null:((100-(values.length-1-i))*5)+','+(100-Math.max(0,Math.min(1,n/scale))*90)}).filter(Boolean).join(' ');return '<svg class="spark" viewBox="0 0 500 110" preserveAspectRatio="none" aria-hidden="true"><path class="gridline" d="M0 10H500 M0 55H500 M0 100H500"/><polyline points="'+pts+'"/></svg>'}
function updateComponentRuntime(u){
 var cap=componentAvailability(selected,inventory,verifiedDisableIds),reason=cap.flags.reason||(!u.known?'Process state is unavailable. Refresh state to check it.':!u.count?'No linked processes in the latest sample.':'');
 $('componentUsage').textContent=(u.known?u.count+' linked processes':'Process state unknown')+' · CPU '+number(u.cpu)+(u.cpu==null?'':'%')+' · RSS '+memory(u.rss)+'. RSS is memory held in RAM, including memory shared with other processes.';
 $('componentRuntime').innerHTML=stateTag(!u.known?'Unknown':u.count?'Running · '+u.count:'Not running',u.known&&u.count?'running':'off');
 $('stopComponent').disabled=componentBusy||!!reason;$('stopComponentReason').textContent=reason;$('stopComponentReason').hidden=!reason;
}
function drawMonitor(d){if(liveData&&liveData.ts&&d.ts&&d.ts<liveData.ts)return;liveData=d;if(Array.isArray(d.processes))setProcessSample(d);setConnection(true);if(inventoryNeedsRefresh){inventoryNeedsRefresh=false;loadApps(true);}var t=d.telemetry||{},m=d.memory||{},cpu=d.cpu||{};histCpu.push(cpu.percent);histRam.push(m.availableBytes==null?null:m.availableBytes/1048576);if(histCpu.length>100){histCpu.shift();histRam.shift();}$('cpuValue').textContent=number(cpu.percent,0)+(cpu.percent==null?'':'%');$('cpuMeta').textContent=(cpu.cores||[]).length+' cores · '+(t.cpu_freq_khz?number(t.cpu_freq_khz/1000,0)+' MHz':'frequency unavailable');$('ramValue').textContent=memory(m.availableBytes);$('ramMeta').textContent='Total '+memory(m.totalBytes);$('diskValue').textContent=memory(d.storage&&d.storage.availableBytes);$('diskMeta').textContent=d.storage?number(d.storage.usedPercent,0)+'% used · '+d.storage.mount:'Unavailable';var rx=null,tx=null;(d.network||[]).forEach(function(n){if(n.rxPerSecond!=null){rx=(rx||0)+n.rxPerSecond;tx=(tx||0)+n.txPerSecond;}});$('networkValue').textContent=rate(rx)+' / '+rate(tx);$('networkMeta').textContent=(d.network||[]).map(function(n){return n.name}).join(' · ');$('cpuChart').innerHTML=spark(histCpu,100);$('ramChart').innerHTML=spark(histRam,m.totalBytes/1048576);$('cores').innerHTML=(cpu.cores||[]).map(function(c){return '<div class="core"><span>'+esc(c.name.toUpperCase())+'</span><div class="bar"><i style="width:'+(c.percent||0)+'%"></i></div><span class="numeric">'+number(c.percent,0)+(c.percent==null?'':'%')+'</span></div>'}).join('');$('uptime').textContent=d.uptimeSeconds==null?'—':'Uptime: '+number(d.uptimeSeconds/3600,1)+' h';$('loadValue').textContent='Load 1 / 5 / 15 min: '+(t.loadavg||'—').split(' ').slice(0,3).join(' / ');$('temperature').textContent=t.soctemp_c==null?'Temperature unavailable':'Temperature: '+number(t.soctemp_c)+' °C';$('zramLogical').textContent=memory(d.zram&&d.zram.logicalBytes);$('zramPhysical').textContent=memory(d.zram&&d.zram.physicalBytes);$('swapFree').textContent=memory(m.swapFreeBytes)+' / '+memory(m.swapTotalBytes);$('topProcesses').className=d.scope==='summary'?'':'table-wrap';$('topProcesses').tabIndex=d.scope==='summary'?-1:0;$('topProcesses').innerHTML=d.scope==='summary'?'<p class="muted">Open Apps and processes to sample processes.</p>':'<table><thead><tr><th>Process</th><th class="numeric">CPU</th><th class="numeric">RSS</th></tr></thead><tbody>'+(d.processes||[]).slice().sort(function(a,b){return (b.cpuPercent||0)-(a.cpuPercent||0)||b.rssBytes-a.rssBytes}).slice(0,5).map(function(p){return '<tr><td>'+esc(p.name)+'</td><td class="numeric">'+number(p.cpuPercent)+'%</td><td class="numeric">'+memory(p.rssBytes)+'</td></tr>'}).join('')+'</tbody></table>';if(d.processes){if(currentPanel==='processes')renderProcesses();if(currentPanel==='apps')render();}if(Array.isArray(d.processes)&&selected&&$('componentUsage')&&!$('detail').hidden){updateComponentRuntime(usage([selected]));}liveStatus();}
var states={R:'Running',S:'Waiting',D:'I/O wait',T:'Stopped',t:'Traced',Z:'Zombie',I:'Idle'};
function renderProcesses(){if(!processData)return;var q=$('processSearch').value.toLowerCase(),kind=$('processKind').value||'all',sort=$('processSort').value||'cpu';var rows=processData.processes.filter(function(p){return (p.name+' '+p.pid).toLowerCase().indexOf(q)>=0&&(kind==='all'||kind==='kernel'&&p.kernel||kind==='user'&&!p.kernel)});rows.sort(function(a,b){return sort==='memory'?b.rssBytes-a.rssBytes:sort==='pid'?a.pid-b.pid:sort==='name'?a.name.localeCompare(b.name):(b.cpuPercent||0)-(a.cpuPercent||0)||b.rssBytes-a.rssBytes});replaceControls($('processRows'),rows.map(function(p){return '<tr><td><button class="process-name" data-process="'+p.pid+'">'+esc(p.name)+'</button>'+(p.appId?'<small class="small-mono muted app-id">'+esc(p.appId)+'</small>':'')+'</td><td class="numeric muted">'+p.pid+'</td><td class="numeric">'+number(p.cpuPercent)+(p.cpuPercent==null?'':'%')+'</td><td class="numeric">'+memory(p.rssBytes)+'</td><td class="state">'+esc(states[p.state]||p.state)+(p.kernel?' · kernel':'')+'</td><td class="numeric muted">'+p.threads+'</td></tr>'}).join('')||'<tr><td colspan="6" class="empty">No matching processes.</td></tr>',['data-process']);$('processCount').textContent=rows.length+' / '+processData.processCount+' processes';}
$('processSearch').oninput=renderProcesses;$('processKind').onchange=renderProcesses;$('processSort').onchange=renderProcesses;
$('processRows').onclick=function(e){var b=e.target.closest('[data-process]');if(!b||!processData)return;var p=processData.processes.find(function(x){return x.pid===+b.dataset.process});if(!p)return;closeFocus=document.activeElement;$('detail').innerHTML='<button id="closeDetail">Close ×</button><h2>'+esc(p.name)+'</h2><p class="muted">'+(p.kernel?'Kernel thread':'User-space process')+'</p><dl><dt>PID / parent</dt><dd>'+p.pid+' / '+p.ppid+'</dd><dt>State</dt><dd>'+esc(states[p.state]||p.state)+'</dd><dt>Sampled CPU</dt><dd>'+number(p.cpuPercent)+(p.cpuPercent==null?'':'%')+'</dd><dt>RSS memory</dt><dd>'+memory(p.rssBytes)+'</dd><dt>Virtual memory</dt><dd>'+memory(p.virtualBytes)+'</dd><dt>Thread</dt><dd>'+p.threads+'</dd></dl><p class="notice">RSS includes shared RAM. Stopping this process may free less.</p>'+(p.appId?'<button id="manageProcessApp">Manage component</button>':'');$('overlay').hidden=false;$('detail').hidden=false;syncOverlayBackground();$('closeDetail').onclick=closeDetail;$('closeDetail').focus();if(p.appId)$('manageProcessApp').onclick=function(){detail(p.appId)};};
var monitorLastAt={};function pollMonitor(){var scope=currentPanel==='dashboard'?'summary':'full';if(Date.now()>=liveUntil||monitorBusy||sampleFetching||document.hidden||['dashboard','processes','apps'].indexOf(currentPanel)<0||Date.now()-(monitorLastAt[scope]||0)<(scope==='summary'?5000:10000))return;monitorBusy=true;monitorLastAt[scope]=Date.now();api(scope==='summary'?'/monitor?scope=summary':'/monitor').then(drawMonitor).catch(function(e){$('sampleStatus').textContent='Data unavailable';$('cpuMeta').textContent=e.message}).finally(function(){monitorBusy=false});}
// Live sampling is off by default: each sample runs commands on the TV. A
// session lasts LIVE_MS and stops by itself; one-off refreshes stay available.
var LIVE_MS=120000;
function liveStatus(){var left=Math.max(0,Math.ceil((liveUntil-Date.now())/1000)),last=liveData?' · last sample '+new Date(liveData.ts).toLocaleTimeString('en-GB'):'';if(left>0)$('sampleStatus').innerHTML='<i class="live-dot"></i>Live · '+Math.floor(left/60)+':'+('0'+left%60).slice(-2)+' left'+esc(last);else $('sampleStatus').textContent='Live updates off'+last;$('liveToggle').textContent=left>0?'Stop live':'Start live · 2 min';}
function setLive(on){liveUntil=on?Date.now()+LIVE_MS:0;liveStatus();if(on){monitorLastAt={};pollMonitor();}}
function sampleOnce(){if(monitorBusy)return;monitorBusy=true;api('/monitor').then(drawMonitor).catch(function(){}).finally(function(){monitorBusy=false});}
$('liveToggle').onclick=function(){setLive(Date.now()>=liveUntil);};
function renderStartup(){if(!bootData)return;var q=$('startupSearch').value.toLowerCase(),mode=$('startupFilter').value,flagged=mode!=='all';replaceControls($('startupRows'),groupApps(bootData.apps).filter(function(g){return g.members.some(function(a){return (g.name+' '+a.appId+' '+a.packageId+' '+(a.name||'')).toLowerCase().indexOf(q)>=0&&(mode==='all'||((a.onboot||a.autorestart)&&(mode==='flags'||a.disabled===false)))})}).map(function(g){return '<tr><td>'+groupName(g,expandedBoot[g.key])+'</td><td>'+stateTag(flagState(g.members,'onboot'),flagState(g.members,'onboot')==='On'?'good':flagState(g.members,'onboot')==='Mixed'?'mixed':'off')+mixedCount(g.members,'onboot')+'</td><td>'+stateTag(flagState(g.members,'autorestart'),flagState(g.members,'autorestart')==='On'?'good':flagState(g.members,'autorestart')==='Mixed'?'mixed':'off')+mixedCount(g.members,'autorestart')+'</td><td>'+tag(groupTag(g),g.members.every(function(a){return a.disabled===false}))+'</td></tr>'+(expandedBoot[g.key]&&g.members.length>1?g.members.map(function(a){return componentRow(a,true)}).join(''):'')}).join('')||'<tr><td colspan="4" class="empty">No apps.</td></tr>',['data-group','data-app']);$('serviceRows').innerHTML=bootData.services.filter(function(s){return (s.name+' '+s.description).toLowerCase().indexOf(q)>=0&&(!flagged||ENABLED_RE.test(s.bootState||''))}).map(function(s){return '<tr><td><span class="small-mono">'+esc(s.name)+'</span></td><td>'+tag(s.bootState||'Unknown',ENABLED_RE.test(s.bootState||''))+'</td><td>'+tag(s.active,s.active==='active')+'</td><td>'+esc(s.sub)+'</td></tr>'}).join('')||'<tr><td colspan="4" class="empty">No matching services.</td></tr>';$('serviceNote').textContent=bootData.serviceError?'Services unavailable: '+bootData.serviceError:'System services are read-only. Static ones may start through dependencies.';}
function loadStartup(){return api('/startup').then(function(d){bootData=d;renderStartup()}).catch(function(e){say(e.message)})}
$('startupSearch').oninput=renderStartup;$('startupFilter').onchange=renderStartup;$('refreshStartup').onclick=loadStartup;$('startupRows').onclick=function(e){var g=e.target.closest('[data-group]'),a=e.target.closest('[data-app]');if(g){expandedBoot[g.dataset.group]=!expandedBoot[g.dataset.group];renderStartup()}else if(a)detail(a.dataset.app)};
document.querySelectorAll('[data-startup]').forEach(function(b){b.onclick=function(){bootMode=b.dataset.startup;document.querySelectorAll('[data-startup]').forEach(function(x){x.setAttribute('aria-pressed',x===b?'true':'false')});$('startupApps').hidden=bootMode!=='apps';$('startupServices').hidden=bootMode!=='services';}});

var componentBusy=false,operationEntries=[],operationSeq=0;
function operationUpdate(entry,state,message){
 entry.state=state;entry.message=message;if(state!=='pending'&&entry.toasted!==state){entry.toasted=state;actionToast(entry);}
 $('operationLog').hidden=false;$('operationEmpty').hidden=true;$('actionsCount').hidden=false;$('actionsCount').textContent=operationEntries.length;
 $('operationSummary').textContent='History · '+(operationEntries.some(function(x){return x.state==='pending'})?'in progress':'this session');
 $('operationItems').innerHTML=operationEntries.map(function(x){return '<div class="operation-item" data-state="'+x.state+'"><small>'+esc(x.time)+' · '+esc(x.target)+'</small><br><strong>'+esc(x.label)+' · '+esc(x.state==='pending'?'In progress':x.state==='warning'?'Check result':x.resultLabel||'Confirmed')+'</strong><p>'+esc(x.message)+'</p></div>'}).join('');
 if(selected&&selected.appId===entry.appId&&!$('detail').hidden){var progress=$('componentProgress');if(progress)progress.textContent=message;}
}
var uiOperationBusy={};
function runUiOperation(key,label,target,button,work){
 if(uiOperationBusy[key])return Promise.resolve(false);
 uiOperationBusy[key]=true;
 var oldDisabled=button&&button.disabled,oldText=button&&button.textContent;
 if(button){button.disabled=true;button.textContent='In progress…'}
 var entry={id:++operationSeq,time:new Date().toLocaleTimeString('en-GB'),label:label,target:target},confirmed=null;
 operationEntries.unshift(entry);operationEntries=operationEntries.slice(0,10);
 operationUpdate(entry,'pending','Waiting for the service to confirm the change…');
 function mark(message,resultLabel){confirmed=message;entry.resultLabel=resultLabel||'Confirmed';operationUpdate(entry,'pending',message+' Refreshing the view…')}
 return Promise.resolve().then(function(){return work(mark)}).then(function(result){entry.resultLabel=result.resultLabel||entry.resultLabel;operationUpdate(entry,result.state||'success',result.message);return result.state!=='warning'}).catch(function(e){
  operationUpdate(entry,'warning',confirmed?confirmed+' View refresh failed: '+e.message+'. Refresh the view; do not repeat the command.':'Result not confirmed: '+e.message+'. Read the state before trying again.');return false;
 }).finally(function(){delete uiOperationBusy[key];if(button){button.disabled=oldDisabled;button.textContent=oldText}});
}
function ruleShape(list){return list.map(function(r){return {id:r.id,enabled:r.enabled!==false,trigger:{type:r.trigger.type,value:r.trigger.type==='physical'?String(+r.trigger.value):r.trigger.value,payload:r.trigger.payload==null?null:r.trigger.payload},actions:r.actions.map(function(a){return [a.type,a.appId||null,a.key||null,a.topic||null,a.type==='mqtt'?String(a.payload==null?'':a.payload):null]})}})}
function saveRuleSet(next,label,button){
 return runUiOperation('rules',label,'Remapper',button,function(mark){return api('/remap').then(function(cur){
   if(!Array.isArray(cur.rules))throw Error('Shortcut list unreadable. Nothing was changed.');
   if(JSON.stringify(ruleShape(cur.rules))!==JSON.stringify(ruleShape(rules))){rules=cur.rules;showRules();throw Error('Shortcuts changed on the TV since this page loaded. The list was reloaded; repeat the change.');}
   return api('/remap',{rules:next});
  }).then(function(d){
  if(!Array.isArray(d.rules)||JSON.stringify(ruleShape(d.rules))!==JSON.stringify(ruleShape(next)))throw Error('Returned rules do not match the requested change');
  rules=d.rules;showRules();
  if(d.persisted!==true)return {state:'warning',message:'Saving was not confirmed: the change may be lost when the TV restarts.'};
  return {resultLabel:'Saved',message:'Saved on the TV.'};
 })});
}
var actionToastTimer=null;
function actionToast(e){var t=$('actionToast');t.textContent=e.label+' · '+e.target+' · '+(e.state==='warning'?'Check result':e.resultLabel||'Confirmed');t.className=e.state==='warning'?'warning':'success';t.hidden=false;clearTimeout(actionToastTimer);actionToastTimer=setTimeout(function(){t.hidden=true},2500)}
function lockComponentControls(){
 var saved=[];['launchApp','toggleApp','bootFlag','restartFlag','stopComponent','uninstallComponent','refreshDetail'].forEach(function(id){var b=$(id);if(b){saved.push({node:b,disabled:b.disabled});b.disabled=true}});
 return function(){saved.forEach(function(x){x.node.disabled=x.disabled})};
}
function componentOutcome(p,r){
 var already=r.changed===false?'Already in the requested state. ':'';
 if(p.action==='disable')return already+'App disabled. Existing processes may keep running until the next launch. This does not confirm a reduction in RAM or CPU usage.';
 if(p.action==='enable')return already+'App enabled. It can be launched; enabling it does not open it.';
 if(p.action==='uninstall')return 'Package removed, including all its components. Reinstall the package to restore it.';
 if(p.action==='stop')return 'No linked processes found after the stop command. The app may start again if requested or if auto restart is on.';
 return already+(p.flag==='onboot'?'Start at boot':'Auto restart')+': '+(p.enabled?'on':'off')+' in the registry. Running processes are unchanged; other components may still start the app.';
}
function factoryOutcome(f){if(!f)return '';if(f.error)return ' The factory test setting could not be checked: '+f.error+'. If the colour test comes back after a restart, use Turn off the factory test in Quick settings.';return ' '+f.message}
function runComponentAction(a,p){
 if(componentBusy)return Promise.resolve(false);
 componentBusy=true;
 var unlock=lockComponentControls(),entry={id:++operationSeq,appId:a.appId,target:(a.name||a.appId)+(p.action==='uninstall'?' · '+a.packageId:''),time:new Date().toLocaleTimeString('en-GB'),label:{disable:'Disable app',enable:'Enable app',stop:'Stop',uninstall:'Uninstall',flags:p.flag==='onboot'?'Start at boot':'Auto restart'}[p.action]};
 operationEntries.unshift(entry);operationEntries=operationEntries.slice(0,10);
 operationUpdate(entry,'pending','Sending the command and checking the TV state…');
 var verified=false,outcome='';
 return api(p.action==='disable'||p.action==='enable'?'/debloat':'/components/action',p.action==='disable'||p.action==='enable'?{action:p.action,appIds:[p.appId]}:p).then(function(r){
  if(r.verified!==true)throw Error('The service did not confirm the requested state.');
  verified=true;outcome=componentOutcome(p,r)+factoryOutcome(r.factoryTest);if(p.action==='uninstall'){closeDetail();}if(r.factoryTest){factoryTestView.state=r.factoryTest.after||null;renderFactoryTest()}
  operationUpdate(entry,'pending',outcome+' Refreshing views…');
  /* Force a post-action sample; inventory and processes can now refresh together. */
  return Promise.all([loadApps(true,true),api('/monitor?refresh=1')]).then(function(r){return drawMonitor(r[1])});
 }).then(function(){operationUpdate(entry,'success',outcome+' App list and processes refreshed.');return true}).catch(function(e){
  inventoryNeedsRefresh=true;if(p.action==='stop'&&String(a.appId).slice(-8)==='AgingApp')loadFactoryTest();
  operationUpdate(entry,'warning',verified?outcome+' State confirmed, but the view could not refresh: '+e.message+'. Refresh the view; do not repeat the command.':'Result not confirmed: '+e.message+'. The command may have taken effect. Refresh the state before trying again.');
  return false;
 }).finally(function(){componentBusy=false;unlock();if(p.action==='uninstall'){delete quickReadAt.keep;delete quickReadAt.uninstall;}   // Quick settings reads its Keep removed count and Uninstall list again
  if(selected&&!$('detail').hidden){var fresh=inventory.find(function(r){return r.appId===a.appId});if(fresh)detail(fresh.appId);}operationUpdate(entry,entry.state,entry.message)});
}
function confirmComponentAction(a,p,label,message,trigger){
 if(componentBusy)return;
 var panel=$('componentConfirmation');panel.hidden=false;
 panel.innerHTML='<h3>'+esc(label)+'</h3><p>'+esc(message)+'</p><div class="drawer-actions"><button id="cancelComponentAction">Cancel</button><button id="confirmComponentAction">'+esc(label)+'</button></div>';
 $('cancelComponentAction').onclick=function(){panel.hidden=true;panel.innerHTML='';if(trigger)trigger.focus()};
 $('confirmComponentAction').onclick=function(){if(this.disabled)return;this.disabled=true;panel.hidden=true;panel.innerHTML='';return runComponentAction(a,p)};
 $('cancelComponentAction').focus();if(panel.scrollIntoView)panel.scrollIntoView({block:'nearest'});
}
function launchComponent(a,confirmed,button){return runUiOperation('component-launch','Open app',a.name||a.appId,button,function(){return api('/apps/launch',confirmed?{appId:a.appId,confirmed:true}:{appId:a.appId}).then(function(){return {resultLabel:'Requested',message:'Launch requested. Check the TV to see if the app opened.'}})})}
/* #135: hotel, shop and factory apps can switch on a mode meant for shops or service centres. The service also refuses them without confirmed:true. */
function confirmLaunch(a,trigger){
 if(componentBusy)return;
 var panel=$('componentConfirmation');panel.hidden=false;
 panel.innerHTML='<h3>Open a hotel, shop or factory app?</h3><p>'+esc(a.name||a.appId)+' may leave the TV in hotel, shop or factory mode after a restart or factory reset. Vetro may be unable to turn it off. Open it only if you know what it does.</p><div class="drawer-actions"><button id="cancelComponentAction">Cancel</button><button id="confirmComponentAction">Open anyway</button></div>';
 $('cancelComponentAction').onclick=function(){panel.hidden=true;panel.innerHTML='';if(trigger)trigger.focus()};
 $('confirmComponentAction').onclick=function(){if(this.disabled)return;this.disabled=true;panel.hidden=true;panel.innerHTML='';return launchComponent(a,true,$('launchApp'))};
 $('cancelComponentAction').focus();if(panel.scrollIntoView)panel.scrollIntoView({block:'nearest'});
}
function bindComponentControls(a){
 function act(p){return runComponentAction(a,p)}
 $('toggleApp').onclick=function(){if(this.disabled)return;var p={action:a.disabled?'enable':'disable',appId:a.appId};if(a.disabled)return act(p);return confirmComponentAction(a,p,'Confirm disable','Disable '+(a.name||a.appId)+'? Existing processes may keep running. '+(a.dependents&&a.dependents.length?'Declared dependents: '+a.dependents.length+'.':''),this)};
 $('bootFlag').onchange=function(){return act({action:'flags',appId:a.appId,flag:'onboot',enabled:this.checked})};
 $('restartFlag').onchange=function(){return act({action:'flags',appId:a.appId,flag:'autorestart',enabled:this.checked})};
 $('stopComponent').onclick=function(){if(this.disabled)return;return confirmComponentAction(a,{action:'stop',appId:a.appId},'Confirm stop','Stop '+(a.name||a.appId)+'? Auto restart may start it again.',this)};
 $('uninstallComponent').onclick=function(){if(this.disabled)return;var siblings=inventory.filter(function(r){return r.packageId===a.packageId});return confirmComponentAction(a,{action:'uninstall',appId:a.appId},'Confirm uninstall','Uninstall package '+a.packageId+' and all '+siblings.length+' of its components? This removes '+siblings.map(function(r){return r.name||r.appId}).join(', ')+'. Reinstall the package to restore it.',this)};
 $('launchApp').onclick=function(){if(this.disabled)return;if(a.launchRisk==='confirm')return confirmLaunch(a,this);return launchComponent(a,false,this)};
 $('refreshDetail').onclick=function(){var button=this;button.disabled=true;return refreshAppsAndMonitor().then(function(){var row=inventory.find(function(r){return r.appId===a.appId});if(row)detail(a.appId);else{closeDetail();say('Component is no longer installed.')}}).catch(function(e){var progress=$('componentProgress');if(progress)progress.textContent='Refresh failed: '+e.message}).finally(function(){button.disabled=false})};
}
var dnsDirty=false;
function dnsState(d){quickData.dns=d;quickReadAt.dns=Date.now();renderQuick();$('dnsEnabled').checked=d.enabled;$('dnsEnabled').disabled=!d.enabled&&!d.domains.length;if(!dnsDirty)$('dnsDomains').value=d.domains.join('\\n');$('dnsStatus').textContent=d.applied?'Filter applied on TV · '+d.domains.length+' domains'+(d.namespaceWarnings&&d.namespaceWarnings.length?' · '+d.namespaceWarnings.length+' inaccessible namespaces':''):d.enabled?'Filter configured, but not applied':'Filter off';$('dnsResolvers').textContent='Current DNS servers (read-only): '+d.resolvers.join(' · ');}
function loadDns(){api('/dns').then(dnsState).catch(function(e){$('dnsStatus').textContent=e.message})}
function domainButtons(domains){return domains.map(function(d){return '<button data-domain="'+esc(d)+'">+ '+esc(d)+'</button>'}).join(' ');}
$('dnsCandidates').innerHTML=${JSON.stringify(require('./blocklist.js').publicGroups())}.map(function(g){return '<div class="dns-group"><h4>'+esc(g.label)+'</h4><p class="section-note">'+esc(g.note)+'</p>'+domainButtons(g.hosts)+'</div>'}).join('');
['dnsCandidates','dnsObserved'].forEach(function(id){$(id).onclick=function(e){var b=e.target.closest('[data-domain]');if(!b)return;var list=$('dnsDomains').value.split(SPACES_RE).filter(Boolean);if(list.indexOf(b.dataset.domain)<0)list.push(b.dataset.domain);$('dnsDomains').value=list.join('\\n');dnsDirty=true;}});
$('dnsEnabled').onchange=function(){return setDns(this.checked)};
$('dnsDomains').oninput=function(){dnsDirty=true};
$('mqttTls').onchange=function(){$('mqttCaField').hidden=!this.checked};
$('saveDns').onclick=function(){var p={action:'apply',enabled:$('dnsEnabled').checked,domains:$('dnsDomains').value.split(SPACES_RE).filter(Boolean)};
return runUiOperation('dns','DNS blocking','TV hosts',this,function(mark){return api('/dns',p).then(function(d){
 var expected=p.domains.map(function(x){return x.toLowerCase().trim()}).filter(function(x,i,a){return a.indexOf(x)===i}).sort();
 if(d.enabled!==p.enabled||!Array.isArray(d.domains)||JSON.stringify(d.domains.slice().sort())!==JSON.stringify(expected))throw Error('Filter configuration not confirmed');
 dnsDirty=false;dnsState(d);
 var message=p.enabled?'Configuration saved. System hosts: '+(d.applied?'filter detected':'filter not detected')+'.':'Filter disabled. System hosts: '+(d.applied?'filter still detected':'filter not detected')+'.';
 var warnings=(d.namespaceWarnings||[]).length,partial=p.enabled!==d.applied||warnings>0;
 return {state:partial?'warning':'success',resultLabel:'Checked on the TV',message:message+(warnings?' '+warnings+' inaccessible namespaces.':'')+' Some apps bypass DNS blocking with cached addresses or their own DNS.'};
})});};
$('observeDns').onclick=function(){var b=this;b.disabled=true;$('dnsObserved').textContent='Observing requests…';api('/dns',{action:'observe'}).then(function(d){$('dnsObserved').innerHTML=d.domains.length?domainButtons(d.domains):'No UDP DNS requests observed during this capture.'}).catch(function(e){$('dnsObserved').textContent=e.message}).finally(function(){b.disabled=false})};
document.querySelectorAll('[data-mode]').forEach(function(b){b.onclick=function(){switchPanel(b.dataset.mode)}});
var mqttLoaded=false,mqttPolling=false,mqttPending=null;
function loadMqtt(strict){if(mqttPolling){if(strict)return mqttPending.then(function(){return loadMqtt(true)});return mqttPending}mqttPolling=true;return mqttPending=api('/mqtt').then(function(d){var c=d.config||{},x=d.status||{};if(!mqttLoaded){$('mqttEnabled').checked=!!c.enabled;$('mqttHost').value=c.host||'';$('mqttPort').value=c.port||(c.tls?8883:1883);$('mqttUser').value=c.username||'';$('mqttPrefix').value=c.topicPrefix||'vetro';$('mqttDevice').value=c.deviceName||'Vetro';$('mqttTls').checked=!!c.tls;$('mqttCaField').hidden=!c.tls;$('mqttCa').value=c.ca||'';var ke=c.keyEvents||{mode:'off',keys:[]};$('mqttKeyMode').value=ke.mode;$('mqttKeys').value=(ke.keys||[]).join(', ');$('mqttKeysField').hidden=ke.mode!=='selected';mqttLoaded=true;}$('mqttCredential').textContent=c.hasPassword?'Password saved; it is not sent back to this page':'No password saved';var names={disabled:'Off',connecting:'Connecting',connected:'Connected to broker',reconnecting:'Reconnecting'};$('mqttState').textContent=(names[x.state]||'State unavailable')+(x.lastError?' · '+x.lastError:'');$('mqttStats').textContent=(x.identity?'Device '+x.identity+' · '+(x.identityPersistent?'saved identity':'temporary identity')+' · ':'')+(x.availabilityTopic?'Availability: '+x.availabilityTopic+' · ':'')+(x.sent||0)+' sent · '+(x.received||0)+' messages received'+(x.connectedAt?' · connected since '+new Date(x.connectedAt).toLocaleTimeString('en-GB'):'');$('mqttSubscriptions').innerHTML=(x.subscriptions||[]).map(function(s){return '<p><code>'+esc(s.topic)+'</code> · '+esc({active:'Subscribed',pending:'Awaiting confirmation',refused:'Refused'}[s.status])+'</p>'}).join('');$('mqttLog').innerHTML=(x.events||[]).slice().reverse().slice(0,12).map(function(e){return '<div>'+new Date(e.ts).toLocaleTimeString('en-GB')+' · '+esc(e.message)+'</div>'}).join('')||'No connection events yet.';return d;}).catch(function(e){$('mqttState').textContent=e.message;if(strict)throw e}).finally(function(){mqttPolling=false;mqttPending=null})}
$('mqttKeyMode').onchange=function(){$('mqttKeysField').hidden=this.value!=='selected'};
$('saveMqtt').onclick=function(){var p={enabled:$('mqttEnabled').checked,host:$('mqttHost').value.trim(),port:Number($('mqttPort').value),username:$('mqttUser').value,topicPrefix:$('mqttPrefix').value,deviceName:$('mqttDevice').value,tls:$('mqttTls').checked,ca:$('mqttCa').value,keyEvents:{mode:$('mqttKeyMode').value,keys:$('mqttKeys').value.split(/[\s,]+/).filter(Boolean).map(Number)}};if($('mqttClearPassword').checked)p.password='';else if($('mqttPassword').value)p.password=$('mqttPassword').value;
return runUiOperation('mqtt','Home Assistant configuration','Home Assistant',this,function(mark){return api('/mqtt',p).then(function(d){
 if(!d.config||d.config.enabled!==p.enabled)throw Error('Configuration save not confirmed');
 $('mqttPassword').value='';$('mqttClearPassword').checked=false;
 var state=(d.status||{}).state,message='Configuration saved. '+(state==='connected'?'Connected to the broker.':state==='disabled'?'Home Assistant connection is off.':'Broker connection not confirmed. Check the Connection panel.');
 mark(message,'Saved');return loadMqtt(true).then(function(){return {resultLabel:'Saved',message:message+' Saving does not confirm message delivery to Home Assistant.'}});
})});};
$('mqttActionType').onchange=function(){$('mqttAppField').hidden=this.value!=='launch';$('mqttKeyField').hidden=this.value!=='key';$('mqttPublishFields').hidden=$('mqttPayloadField').hidden=this.value!=='mqtt'};
function renderMqttRules(){$('mqttRules').innerHTML=rules.map(function(r){return '<div class="rule"><span><code>'+esc(r.trigger.type+' / '+r.trigger.value)+'</code>'+(r.trigger.payload!=null?' · required payload':'')+' → '+r.actions.filter(function(a){return a.type!=='when'}).map(function(a){return esc(a.type==='mqtt'?'MQTT '+a.topic:a.type==='launch'?a.appId:a.type==='screenoff'?'Turn off screen':a.type==='none'?'Nothing (key off)':a.key)}).join(', ')+whenTag(r)+' · '+(r.enabled?'On':'Off')+'</span><button data-mqtt-toggle="'+esc(r.id)+'">'+(r.enabled?'Turn off':'Turn on')+'</button><button class="danger" data-mqtt-delete="'+esc(r.id)+'">Delete rule</button></div>';}).join('')||'No rules yet. Choose a trigger and an action above, then select Add rule.';}
$('mqttRules').onclick=function(e){var id=e.target.dataset.mqttDelete||e.target.dataset.mqttToggle;if(!id)return;var next=rules.filter(function(r){return !e.target.dataset.mqttDelete||r.id!==id}).map(function(r){return r.id===id&&e.target.dataset.mqttToggle?Object.assign({},r,{enabled:!r.enabled}):r});return saveRuleSet(next,e.target.dataset.mqttDelete?'Delete rule':'Rule state',e.target)};
$('saveMqttRule').onclick=function(){var type=$('mqttTriggerType').value,trigger={type:type,value:$('mqttTrigger').value.trim()},kind=$('mqttActionType').value;if(type==='mqtt'&&$('mqttMatch').value)trigger.payload=$('mqttMatch').value;var action=kind==='launch'?{type:kind,appId:$('mqttTarget').value}:kind==='key'?{type:kind,key:$('mqttKey').value}:{type:kind,topic:$('mqttOutput').value.trim(),payload:$('mqttPayload').value};var next=rules.concat([{id:'rule_'+Date.now(),enabled:true,trigger:trigger,actions:[action].concat($('mqttWhen').value?[{type:'when',screen:$('mqttWhen').value}]:[])}]);return saveRuleSet(next,'Add rule',this)};
setInterval(function(){if(currentPanel==='mqtt'&&!document.hidden)loadMqtt()},3000);
var tvSettingsData=null,settingBusy=false,settingsSection='picture',catalogData=null,catalogValues={},catalogError=null,privacyData=null,hbbtvData=null,privacyError=null;
function settingDisplay(x){return x.error?'Unavailable':x.value==null?'Unknown':x.boolean?(x.value?'On':'Off'):x.options&&x.options[x.value]?x.options[x.value]:x.coded?'Code '+x.value:x.value;}
function settingNote(x){return (x.hint?'<div class="muted">'+esc(x.hint)+'</div>':'')+(x.access==='firmware'?'<div class="muted">Reported as supported by this TV.</div>':'');}
function settingEdit(x){if(!x.writable)return '<span class="muted">'+esc(x.error||x.readOnlyReason||'Read-only')+'</span>';if(x.options)return '<select id="setting-'+esc(x.id)+'" aria-label="'+esc(x.label)+'">'+x.options.map(function(o,i){return '<option value="'+i+'" '+(x.value===i?'selected':'')+'>'+esc(o)+'</option>';}).join('')+'</select><button data-setting="'+esc(x.id)+'" '+(settingBusy?'disabled':'')+'>Save</button>'+settingNote(x);if(x.boolean)return '<select id="setting-'+esc(x.id)+'" aria-label="'+esc(x.label)+'"><option value="0" '+(x.value===0?'selected':'')+'>Off</option><option value="1" '+(x.value===1?'selected':'')+'>On</option></select><button data-setting="'+esc(x.id)+'" '+(settingBusy?'disabled':'')+'>Save</button>'+settingNote(x);return '<input type="number" id="setting-'+esc(x.id)+'" aria-label="'+esc(x.label)+'" min="'+esc(x.min)+'" max="'+esc(x.max)+'" step="1" value="'+esc(x.value)+'"><button data-setting="'+esc(x.id)+'" '+(settingBusy?'disabled':'')+'>Save</button>'+settingNote(x);}
function settingsList(pairs,q){return '<dl>'+pairs.filter(function(p){return !q||(p[0]+' '+(p[1]==null?'':p[1])).toLowerCase().indexOf(q)>=0}).map(function(p){return '<dt>'+esc(p[0])+'</dt><dd>'+esc(p[1]==null||p[1]===''?'Unknown':p[1])+'</dd>'}).join('')+'</dl>';}
function renderNetworkSettings(n,q){var a=n.active||{},v4=a.ipv4||{},v6=a.ipv6||{},v6c=a.ipv6Configured||{},type={ethernet:'Ethernet · wired',wifi:'Wi-Fi'},state={ready:'Connected',online:'Connected · online',idle:'Disconnected',association:'Associating',configuration:'Configuring',failure:'Error',disconnect:'Disconnected'},method={dhcp:'Automatic · DHCP',manual:'Manual',auto:'Automatic',off:'Off'};
function dnsNames(list){return (list||[]).map(function(x){return x==='ipv4.dhcp'?'From IPv4 DHCP':x==='ipv6.unknown'?'IPv6 origin not reported':x;}).join(' · ');}
var pairs=[['Connection',type[a.type]||a.type],['State',state[a.state]||a.state],['Active interface',a.interface],['MAC address',a.mac],['IPv4 · method',method[v4.Method]||v4.Method],['IPv4 address',v4.Address],['Subnet mask',v4.Netmask],['Gateway IPv4',v4.Gateway],['DHCP server',v4.DHCPServerIP],['DHCP lease duration',v4.DHCPLeaseDuration==null?null:v4.DHCPLeaseDuration+' s'],['IPv6 · method',method[v6.Method]||v6.Method],['IPv6 address',v6.Address?v6.Address+'/'+v6.PrefixLength:null],['Gateway IPv6',v6.Gateway||v6c.Gateway||((n.defaultRoutes6||[]).find(function(r){return r.interface===a.interface})||{}).gateway],['System DNS servers',(n.resolvers||[]).join(' · ')],['ConnMan DNS servers',dnsNames(a.nameservers)],['Configured DNS in ConnMan',dnsNames(a.nameserversConfigured)],['Proxy',(a.proxy||{}).Method==='direct'?'Direct connection · no proxy':(a.proxy||{}).Method],['Auto connect',a.autoConnect==null?null:a.autoConnect?'On':'Off'],['MTU',a.mtu],['mDNS',a.mdns==null?null:a.mdns?'On':'Off']];
if(q&&!pairs.some(function(p){return (p[0]+' '+(p[1]==null?'':p[1])).toLowerCase().indexOf(q)>=0})&&!(n.interfaces||[]).some(function(i){return (i.name+' '+i.mac+' '+i.addresses.map(function(x){return x.address}).join(' ')).toLowerCase().indexOf(q)>=0}))return '';
var cards='<div class="panel"><h2>Active connection</h2>'+settingsList(pairs,q)+(n.configurationError?'<p class="notice">'+esc(n.configurationError)+'</p>':'')+'<p class="notice">Network settings are read-only here.</p><div class="row"><button id="settingsToDns">Open DNS blocking</button></div></div>';
var interfaces=(n.interfaces||[]).filter(function(i){return !q||(i.name+' '+i.mac+' '+i.state+' '+i.addresses.map(function(x){return x.address}).join(' ')).toLowerCase().indexOf(q)>=0;});
if(interfaces.length)cards+='<div class="panel"><h2>Available interfaces</h2><div class="table-wrap settings-table"><table><thead><tr><th>Interface</th><th>Connection</th><th>MAC</th><th>Addresses</th></tr></thead><tbody>'+interfaces.map(function(i){return '<tr><td>'+esc(i.name)+(i.name===a.interface?' · active':'')+'</td><td>'+esc({UP:'On',DOWN:'Disconnected',DORMANT:'Waiting',UNKNOWN:'Unknown'}[i.state]||i.state)+'</td><td>'+esc(i.mac)+'</td><td>'+i.addresses.map(function(x){return esc(x.address)+' <span class="muted">'+esc(x.scope)+'</span>';}).join('<br>')+'</td></tr>';}).join('')+'</tbody></table></div><p class="notice">Network passwords are not read.</p></div>';
return cards;}
function renderTVSettings(){if(settingsSection==='privacy'){renderPrivacy();return;}if(settingsSection==='catalog'){renderCatalog();return;}if(!tvSettingsData)return;var d=tvSettingsData,q=$('settingSearch').value.toLowerCase().trim(),names={picture:'Picture',audio:'Audio',advanced:'Advanced picture'},html='';
Object.keys(names).forEach(function(g){if(!q&&settingsSection!==g)return;var rows=d.items.filter(function(x){return x.group===g&&(!q||(x.label+' '+names[g]).toLowerCase().indexOf(q)>=0);});if(!rows.length)return;html+='<div class="panel"><h2>'+names[g]+'</h2><div class="table-wrap settings-table"><table><thead><tr><th>Setting</th><th>Value</th><th>Edit</th></tr></thead><tbody>'+rows.map(function(x){return '<tr><td>'+esc(x.label)+'</td><td>'+esc(settingDisplay(x))+'</td><td>'+settingEdit(x)+'</td></tr>';}).join('')+'</tbody></table></div></div>';});
if(settingsSection==='audio'&&!q)html+='<div class="panel"><h2>Volume and mute</h2><div class="row"><button data-audio-key="XF86AudioLowerVolume">Volume −</button><button data-audio-key="XF86AudioRaiseVolume">Volume +</button><button data-audio-key="XF86AudioMute">Toggle mute</button></div><p class="notice">Sends native volume keys; the current level is not shown.</p></div>';
if(settingsSection==='network'&&!q||q){html+=renderNetworkSettings(d.network||{},NETWORK_QUERY_RE.test(q)?'':q);}
if(!q&&settingsSection==='sources'||q&&SOURCES_QUERY_RE.test(q))html+=renderInputChoices();
if(!q&&settingsSection==='device'||q&&DEVICE_QUERY_RE.test(q)){var labels={model:'Series',realModel:'Model',firmware:'Firmware',modelCode:'Model code',localSet:'Region',smartHubServer:'Smart Hub server',platformVersion:'Tizen version'};html+='<div class="panel"><h2>TV information</h2>'+settingsList(Object.keys(d.device||{}).map(function(k){return [labels[k]||k,d.device[k]];}),q)+'</div>';}
$('settingGroups').innerHTML=html||'<p class="empty">No matching settings.</p>';if($('settingsToDns'))$('settingsToDns').onclick=function(){switchPanel('dns')};
$('settingStatus').textContent=d.error||('Read at '+new Date(d.ts).toLocaleTimeString('en-GB')+' · '+d.items.length+' values · '+d.items.filter(function(x){return x.writable}).length+' editable. '+d.scope);}
document.querySelectorAll('[data-settings-mode]').forEach(function(b){b.onclick=function(){settingsSection=b.dataset.settingsMode;$('settingSearch').value='';document.querySelectorAll('[data-settings-mode]').forEach(function(x){x.setAttribute('aria-pressed',x===b?'true':'false')});if(settingsSection==='catalog')loadCatalog();else if(settingsSection==='privacy')loadPrivacy();else renderTVSettings();};});
// Settings and controls has two levels: the groups (tabs) and, inside the ones that have several, the sections.
var settingsGroupModes={sound:['picture','audio'],network:['network','sources'],privacy:['privacy'],device:['device','advanced','catalog'],keys:[]};
function showSettingsGroup(g){var modes=settingsGroupModes[g]||[];document.querySelectorAll('[data-settings-group]').forEach(function(t){var on=t.dataset.settingsGroup===g;t.setAttribute('aria-selected',on?'true':'false');t.tabIndex=on?0:-1});$('settingsBody').hidden=g==='keys';$('settingsKeys').hidden=g!=='keys';$('settingsModes').hidden=modes.length<2;document.querySelectorAll('[data-settings-mode]').forEach(function(b){b.hidden=modes.indexOf(b.dataset.settingsMode)<0});if(g!=='keys'&&modes.indexOf(settingsSection)<0){var first=document.querySelector('[data-settings-mode="'+modes[0]+'"]');if(first)first.onclick()}}
document.querySelectorAll('[data-settings-group]').forEach(function(t){t.onclick=function(){showSettingsGroup(t.dataset.settingsGroup)}});
$('settingsGroups').onkeydown=function(e){var tabs=[].slice.call(document.querySelectorAll('[data-settings-group]')),i=tabs.indexOf(document.activeElement),n=e.key==='ArrowRight'?i+1:e.key==='ArrowLeft'?i-1:e.key==='Home'?0:e.key==='End'?tabs.length-1:null;if(n===null||i<0)return;e.preventDefault();var next=tabs[(n+tabs.length)%tabs.length];next.focus();showSettingsGroup(next.dataset.settingsGroup)};
// About Vetro: a native dialog (focus is kept inside it and Escape closes it).
function closeAbout(){var d=$('aboutDialog');if(d.close)d.close();else d.removeAttribute('open')}
// The photo is decoded when About first opens, not with every page load.
var ABOUT_PHOTO=${JSON.stringify(aboutPhoto)};
$('aboutBtn').onclick=function(){if(navOpen())setNav(false);var ph=document.querySelector('.about-photo');if(ph&&!ph.getAttribute('src'))ph.setAttribute('src',ABOUT_PHOTO);$('aboutVersion').textContent=$('appVersion').textContent;var d=$('aboutDialog');if(d.showModal)d.showModal();else d.setAttribute('open','');$('aboutClose').focus()};
$('aboutClose').onclick=closeAbout;
$('aboutDialog').onclick=function(e){if(e.target===this)closeAbout()};

function loadTVSettings(strict){loadInputChoices();if(!strict&&settingsSection==='privacy')return loadPrivacy();if(!strict&&settingsSection==='catalog')return loadCatalog();return api('/tv-settings').then(function(d){if(strict&&d.error)throw Error(d.error);tvSettingsData=d;renderTVSettings();return d}).catch(function(e){$('settingStatus').textContent=e.message;if(strict)throw e})}
$('settingSearch').oninput=renderTVSettings;$('refreshSettings').onclick=function(){return loadTVSettings()};
function loadPrivacy(strict){privacyError=null;return Promise.all([api('/privacy'),api('/hbbtv')]).then(function(d){privacyData=d[0];hbbtvData=d[1];renderPrivacy();renderQuick();}).catch(function(e){privacyError=e.message;renderPrivacy();if(strict)throw e;});}
function renderPrivacy(){if(settingsSection!=='privacy')return;function word(v,yesText,noText){return v==null?'Unknown':v?yesText:noText;}$('settingStatus').textContent=privacyError||'Privacy state from the TV. Consents are read-only.';if(!privacyData){$('settingGroups').textContent=privacyError||'Reading privacy state…';return;}var d=privacyData,h=hbbtvData||{},pairs=[['HbbTV app',word(d.hbbtv.appRunning,'Running','Not running')],['HbbTV stored value',h.value],['Saved previous value',h.restoreValue],['Do Not Track value',d.doNotTrack],['ACR recognition',d.acr.recognitionStatus],['Advertising ID',word(d.adId.psidPresent,'Present','Not present')],['TV Plus consent',word(d.tvPlusConsent,'Given','Not given')]];$('settingGroups').innerHTML='<div class="panel"><h2>Privacy and HbbTV</h2>'+(h.value!=null?hbbtvSwitch(h):'')+settingsList(pairs,'')+'<p class="notice">Applies your HbbTV choice and reloads HbbTV. Check the red button on the TV afterwards.</p></div><div class="panel"><h2>Reported consents</h2>'+(d.agreementsAvailable===true?settingsList((d.agreements||[]).map(function(x){return [x.id,word(x.agreed,'Given','Not given')];}),''):'<p>Consent state unavailable.</p>')+'<p class="notice">'+esc(d.scope)+'</p></div>';}
function loadCatalog(){catalogError=null;return api('/tv-menu').then(function(d){catalogData=d;renderCatalog();}).catch(function(e){catalogError=e.message;renderCatalog();});}
function renderCatalog(){if(settingsSection!=='catalog')return;var q=$('settingSearch').value.toLowerCase().trim();$('settingStatus').textContent=catalogError||'';if(!catalogData){$('settingGroups').textContent=catalogError||'Reading catalog…';return;}var rows=catalogData.items.filter(function(x){return !q||(x.id+' '+x.group+' '+x.vconfKey+' '+x.provider).toLowerCase().indexOf(q)>=0;});$('settingGroups').innerHTML='<div class="panel"><h2>TV catalog · '+rows.length+' entries</h2><p class="notice">Some entries open TV panels or need a provider. Values are read one at a time.</p><div class="table-wrap settings-table"><table><thead><tr><th>Entry / group</th><th>Value / state</th><th>Source / access</th></tr></thead><tbody>'+rows.map(function(x){var v=catalogValues[x.id],status=v&&v.status||x.readStatus,readable=x.readable!==false&&status!=='storage-missing',label=v&&v.error?'Read failed: '+v.error:status==='provider-required'?(x.capability==='tv-panel'?'TV panel':'Requires a TV provider'):status==='storage-missing'?'Not available in storage':v&&v.value!=null?v.value:'Not read',access=x.capability==='tv-panel'?'TV panel · open on the TV':status==='provider-required'?'Provider access unavailable':status==='storage-missing'?'Storage key missing':(status==='storage-readable'?'Storage readable':'Not read')+' ';return '<tr><td>'+esc(x.id)+'<br><span class="muted">'+esc(x.group||'Group not declared')+'</span></td><td>'+esc(label)+(readable?' <button data-catalog-id="'+esc(x.id)+'">Read value</button>':'')+'</td><td>'+esc(x.vconfKey)+'<br><span class="muted">'+esc(x.provider||'Provider not declared')+' · '+access+(x.danger?' · Protected setting':'')+'</span></td></tr>';}).join('')+'</tbody></table></div></div>';}

$('settingGroups').onchange=function(e){if(e.target.dataset&&e.target.dataset.hbbtvSwitch!=null)return setHbbtv(e.target.checked);};
$('settingGroups').onclick=function(e){var input=e.target.closest('[data-input-source]');if(input)return selectInputChoice(Number(input.dataset.inputSource),input);if(e.target.closest('[data-refresh-inputs]'))return loadInputChoices();var c=e.target.closest('[data-catalog-id]');if(c){c.disabled=true;var id=c.dataset.catalogId;api('/tv-menu?id='+encodeURIComponent(id)).then(function(d){catalogValues[id]=d;}).catch(function(e){catalogValues[id]={error:e.message};}).finally(renderCatalog);return;}var audio=e.target.closest('[data-audio-key]');if(audio){k(audio.dataset.audioKey);return;}var b=e.target.closest('[data-setting]');if(!b||settingBusy)return;var x=tvSettingsData.items.find(function(x){return x.id===b.dataset.setting}),v=Number($('setting-'+x.id).value);if(!$('setting-'+x.id).value.trim()||!Number.isInteger(v)||v<x.min||v>x.max){say('Allowed value: '+x.min+'–'+x.max);return}settingBusy=true;return runUiOperation('settings','Change setting',x.label,b,function(mark){return api('/tv-settings',{id:x.id,value:v,expected:x.value}).then(function(d){if(d.verified!==true||d.id!==x.id||d.value!==v)throw Error('Requested value not confirmed');var message=x.label+': '+d.previous+' → '+d.value+' read from the TV. Applies to the current source. Apps and HDR can change the context.';mark(message,'Checked on the TV');return loadTVSettings(true).then(function(){return {resultLabel:'Checked on the TV',message:message}})}).catch(function(e){return loadTVSettings().catch(function(){}).then(function(){throw e})});}).finally(function(){settingBusy=false;renderTVSettings()});};
// --- Quick settings: shared state with the Debloater, DNS blocking and TV settings ---
var quickGroups=${JSON.stringify(quickGroups)},quickState=${quickStateFn.toString()};
var restoreView={plan:null,error:null,result:null,confirm:false,eraseConfirm:false,erased:null,loading:false};
var quickData={dns:null,leftovers:null,leftoversError:null,hbbtvError:null,wins:null,winsError:null,root:null},quickBusy=false,quickConfirm=null,leftoverConfirm=false;
// Every Quick settings switch is a win: on means it is applied, off puts the TV back. Memory figures were measured on a Q80A.
var launcherEnabled=null;
var groupTitles={'tracking-all':'Disable advertising and tracking services','voice-all':'Disable all voice assistants',alexa:'Disable Alexa',google:'Disable Google Assistant',bixby:'Disable Bixby',voice:'Disable the other voice services','samsung-home':'Disable Samsung Home'};
var winCopy={
 hbbtv:{title:'Disable HbbTV',desc:'Stops the red-button app and the service that restarts it, now and after every restart.',
  detail:'Turns HbbTV off, disables its service app (where present) and stops both after a restart. On Tizen 9 and later, where Samsung\u2019s own watchdog starts HbbTV again, it also disables the HbbTV app itself, so apps that open through HbbTV (such as SVT Play) cannot open while this is on. Turning this off restores the previous menu value, enables them again and starts them. Service disable by zabique; the app disable by swiezaczek.'},
 multiscreen:{title:'Disable Multi View autostart',desc:'Multi View stops loading in the background; it still opens, a little slower the first time.',
  detail:'Stops Multi View now and prevents it from loading at startup.'},
 ambient:{title:'Stop Ambient',desc:'Stops Ambient now and after every restart; you can still open it yourself.',
  detail:'Stops Ambient now and after every restart. Switch off to start it again.'},
 telemetry:{title:'Stop viewing-data collection',desc:'Stops screen recognition, key-press logging and usage logs, now and after every restart.',
  detail:'Stops contents-recognition-service (recognises the app, content type and channel on screen), canalysis, pisa-service and adagent-service (analytics and ads), mirroring-recognition-manager, contents-ui-detector-service and contents-ott-detector-service (find thumbnails and app screens in the picture), kpi-logging (key presses), emergency-log-transmitter and devicetracker. canalysis and pisa-service are kept off across restarts with the files their own start-up units check; the rest are masked until the next restart and masked again at about 10 s of every boot (through the AT-HUB boot step where the TV has it, otherwise when Vetro starts), together with abnormal_user_behavior and issue_report_agent (diagnostic reports) and media-analytics-service. data-service collects KPI logs (its configuration lists remote keys, apps, channels, volume and the advertising ID among the sources) and its log endpoints are on lcprd1.samsungcloudsolution.net; other components start it again, so that host is also added to the saved list of the domain filter. What it sends was not inspected, the connection is encrypted. Turn on Enable DNS blocking to apply it. Switch off to start everything again and remove the host if Vetro added it. Some TV features that report back to Samsung, such as targeted suggestions, may stop updating. canalysis also works on logo recognition for HDMI inputs and pisa-service starts feature services and handles ad terms, so source recognition or some consent screens may change; neither was tested.'},
 airplay:{title:'Disable AirPlay',desc:'Stops the AirPlay receiver now and after every restart. Casting from an Apple device to this TV does not work while this is on.',
  detail:'Stops the receiver and AirPlay app and prevents the receiver from starting at boot. Turning this off restarts the receiver. Method by zabique.'},
 remotesupport:{title:'Disable Samsung remote support',desc:'Stops the services Samsung\u2019s support staff use to look at and control this TV from a distance, now and after every restart.',
  detail:'Masks remote-management (remote control by Samsung\u2019s support), samsung-easy-support (Easy Support) and remote-shop-care-hub (remote care of shop TVs). They start only when something calls them; while this is on they cannot start. Remote PC, the TV\u2019s own remote desktop client, is left alone. The masks last until the next restart and are put back at every boot. Idea from samshush.'},
 delivery:{title:'Disable background app delivery',desc:'Stops Samsung\u2019s background service that installs and updates its own apps without asking, now and after every restart.',
  detail:'Masks was-background-update (Block firmware and software updates masks it too) and, on TVs that have them (2022 and later), disables the WAS app sync, app update and built-in upgrade apps. Turning this off unmasks the service and enables only the apps Vetro switched off. Idea from samshush.'},
 wifipresence:{title:'Disable Wi-Fi presence',desc:'Stops Samsung\u2019s service that senses phones near the TV over Wi-Fi, now and after every restart. Features that react to someone near the TV may stop working.',
  detail:'Masks com.samsung.tv.wifi-presence and the unit that starts it when a phone sets up the TV. Setting the TV up from a phone, and features that wake or dim the screen when someone is near, may need it. Idea from samshush.'},
 keyguides:{title:'Hide remote key guides',desc:'Stops the picture of the remote that pops up on Vol, Play and other keys (\u201cPress Volume: Mute\u201d), now and after every restart.',
  detail:'Samsung\u2019s volume and TV apps show the guide until they note it was seen; on 2024 and later TVs that note is lost at every power-on. Vetro marks the guides as seen now and after each restart. Switch off to let Samsung show them again.'},
 tvstoreboot:{title:'Keep TV-Store running with the TV',desc:'Lets TV-Store update apps while it is closed. Some firmware turns this off after every install; Vetro turns it back on when it finds it off.',
  detail:'TV-Store asks the TV to start its background service when the TV starts, so it can update apps without being opened (its switch Update while TV-Store is closed). Some firmware drops that flag when TV-Store is installed or updated. With this on, Vetro reads the flag of that one service in the TV\u2019s package list at every start and every half hour, and sets it again if it is off. Nothing else is changed: no download, no install, auto-restart is left alone. The flag counts from the next time the TV starts; TV-Store\u2019s Settings then say when the TV last started it by itself. Where the flag is on, TV-Store\u2019s service runs from the start of the TV and its port 8077 is open in your home network, even with every switch of TV-Store off. Turning this off puts the flag back to off only if Vetro had turned it on. Idea and first version as a Shard by PatrickSt1991.'},
 firmware:{title:'Block firmware and software updates',desc:'Samsung is actively trying to block root with remote firmware updates. This helps stop unwanted Samsung updates by stopping the update services it knows and keeping them from starting again, but it cannot block every way an update can arrive, so the TV may still update.',
  detail:'Samsung is actively trying to block root with remote firmware updates; this blocks the whole update stack while it is on, not just the menu toggle: OTA firmware (SWU/OTN: auto-upgrade, verifier, downloader and installer), Web App Service background app/package updates, EMP/app-binary downloads, VD system components, the preview updater and the boot-time apply of an already staged image. The units are stopped and masked at runtime (the firmware image is read-only) and the lock is applied again after every restart, through the AT-HUB boot step built into the firmware where it exists (before the update services can start) and with the Vetro root agent everywhere else; the auto-update and EMP switches are turned off and the download markers removed. Samsung can also ask the TV to restart into its own update mode, which starts before Vetro and installs from Samsung’s servers: while this is on, that request is removed as soon as it is written, and at every restart, and Samsung’s own setting that lets a large update be downloaded in that mode is kept off. Two update servers one owner reported are added to Vetro’s DNS blocking list; they are blocked only while Enable DNS blocking is on, and only while Vetro runs, so for the update mode block them on your router too. A USB update from the TV menu needs this off. Turning it off unmasks the units, ends the guard, takes out the servers Vetro added and restores the previous auto-update value. This cannot block every way an update can arrive, so the TV may still update; a firmware update that lands anyway replaces everything this does.'},
 quickboot:{title:'Quick boot',desc:'Starts Vetro and the launcher earlier after power-on. On some newer TVs it makes no difference.',
  detail:'Measured on a 2021 TV (Tizen 6.0); on a 2024 The Frame (Tizen 9) it saved no time, as Vetro starts there with Samsung’s web services. Creates the four boot-completion markers the TV waits for at about 10 s, through the same AT-HUB boot step the update lock uses. The vendor update services are left alone and keep failing as before, so the boot targets are not delayed. Measured on a Q80A: Vetro from about 97 s to 28-31 s, the launcher from about 103 s to 42-45 s. It adds its boot hook file under /opt/etc/root-hooks.d and keeps the vendor copy; a TV without the AT-HUB step cannot use it. On Tizen 6.5 and 9 it also sets the system-default event the user boot waits for; those models are untested. Turning it off restores the vendor script when no other tool uses the boot hook and the update lock is off too. Experimental: tested on a Q80A only; the boot order or another model may differ.'}
};
function fileSize(n){return n==null?'—':n<1048576?number(n/1024,0)+' KiB':number(n/1048576,1)+' MiB'}
function chip(text,kind){return '<span class="state-chip '+(kind||'')+'">'+esc(text)+'</span>'}
function switchMarkup(attrs,on,disabled,label,words){return '<label class="switch"><input type="checkbox" role="switch" '+attrs+(on?' checked':'')+(disabled?' disabled':'')+' aria-label="'+esc(label)+'"><span>'+(words?words[on?0:1]:on?'On':'Off')+'</span></label>'}
function quickItem(key,title,desc,state,control,extra,after){return '<div class="quick-item" data-quick-item="'+esc(key)+'"><div><h3>'+esc(title)+'</h3>'+(desc?'<p>'+esc(desc)+'</p>':'')+'<div class="quick-state">'+state+'</div>'+(extra||'')+'</div>'+control+(after||'')+'</div>'}
function winState(id){
 var w=quickData.wins&&quickData.wins.wins[id];return w?w.status:null}
function hbbtvSwitch(h){var on=!h.off,blocked=h.off&&!h.canRestore;return switchMarkup('data-hbbtv-switch',on,settingBusy||blocked,'HbbTV')+(blocked?'<p class="section-note">The previous value was not saved by Vetro. Turn HbbTV on from the TV menu.</p>':'')}
// What a group in the partial state still lacks: members enabled, startup flags, and Samsung's own "do not start" files for its
// background services (missing while the members are off, or left behind while they are on).
function partialText(s){var parts=[],open=s.markersOpen||[],left=s.markersBlocked||[],allOn=s.enabled.length&&!s.disabled.length;
 if(s.enabled.length&&!(allOn&&left.length))parts.push(s.enabled.length+' of '+s.installed.length+' components still enabled');
 if(s.flagged&&s.flagged.length)parts.push(s.flagged.length+' still start'+(s.flagged.length===1?'s':'')+' at boot or restart');
 if(!s.enabled.length&&open.length)parts.push(open.length+' background service'+(open.length===1?'':'s')+' can still start');
 if(allOn&&left.length)parts.push(left.length+' background service'+(left.length===1?' is':'s are')+' still kept from starting');
 return ['Partly done'].concat(parts).join(' · ');}
// s: the group's state, when the caller already has it.
function groupItem(g,compact,s){
 s=s||quickState(g,inventory,quickData.markers);var rows=s.installed.map(function(id){return inventory.find(function(a){return a.appId===id})});
 var title=groupTitles[g.id]||'Disable '+g.label;
 var done=s.status==='off';
 var state=!inventory.length?appsChip():s.status==='unavailable'?chip('Not installed on this TV'):s.status==='unknown'?chip('State unavailable · refresh the app list','partial'):done?chip(compact&&s.installed.length===1?'Done':'Done · '+s.installed.length+' component'+(s.installed.length===1?'':'s')+' disabled','on'):s.status==='on'?'':chip(partialText(s),'partial');
 var homeLocked=g.id==='samsung-home'&&launcherEnabled!==false;
 var disabled=quickBusy||winsBusy||homeLocked||['on','off','partial'].indexOf(s.status)<0;
 if(homeLocked)state+=chip(launcherEnabled?'Locked while the Vetro launcher is on':'Reading launcher state…');
 var list=rows.length>(compact?1:0)?'<details><summary>'+rows.length+' component'+(rows.length===1?'':'s')+'</summary><ul class="member-list">'+rows.map(function(a){return '<li><button data-quick-app="'+esc(a.appId)+'">'+esc(a.appId)+'</button>'+chip(a.disabled?'Disabled':'Enabled',a.disabled?'on':'')+(a.disabled&&(a.onboot||a.autorestart)?chip('Startup setting saved','partial'):'')+'</li>'}).join('')+'</ul></details>':'';
 var confirmText=g.confirmText?g.confirmText:g.confirm?'Samsung’s Home stops now and the Home key no longer opens it. While it is off the TV may not finish starting: turn it back on before you restart or switch off the TV. Map the Home key to your other launcher in the Remapper first. Another app in Vetro UI → Launcher → Home and sources does the same without this risk.':'The microphone button on the remote and voice control stop working'+(g.everything?', and so do Voice Guide (read-aloud) and voice suggestions in search':'')+' until you turn this off again. Running components stop now.';
 var confirm=quickConfirm===g.id&&!homeLocked?'<div class="inline-confirm" role="group" aria-label="Confirm '+esc(title)+'"><p><strong>'+esc(title)+'?</strong> '+esc(confirmText)+'</p><div class="row"><button data-quick-cancel>Cancel</button><button class="primary" data-quick-confirm="'+esc(g.id)+'">'+esc(title)+'</button></div></div>':'';
 return quickItem(g.id,title,compact?'':g.description,state,switchMarkup('data-quick-toggle="'+esc(g.id)+'"',done,disabled,title),list,confirm);
}
// What a switch in the partial state still lacks. The firmware lock: units masked out of the update units found, and the Auto update value.
function winPartial(id,w){
 if(id==='keyguides')return 'a guide can still show';
 if(id==='tvstoreboot')return w.installed===false?'TV-Store is not installed':'it was turned off again; Vetro tries again soon';
 if(id==='quickboot')return 'the early boot step is not installed';
 if(id==='telemetry')return w.running+' service'+(w.running===1?'':'s')+' started again';
 if(id==='remotesupport'||id==='delivery'||id==='wifipresence')return w.running?'a service is running again':w.masked<w.units?w.masked+' of '+w.units+' services blocked':w.appsOff<w.apps?(w.apps-w.appsOff)+' app'+(w.apps-w.appsOff===1?' is':'s are')+' still on':'not every service is blocked';
 if(id!=='firmware')return 'Samsung started it again';
 var n=w.masked,m=w.units;
 if(m>0&&n>0&&n<m)return n+' of '+m+' update services blocked';
 if(m>0&&!n)return 'no update service blocked'+(w.value===0?', Auto update is off':'');
 return w.value?'Auto update is on':'some update services are still reachable';
}
// Without root no win can be switched (they stop services, mask units, write vconf): no switch, and the firmware card says what
// still protects the TV. With root (or before the root state is known) the switches are as they always were.
var FW_NO_ROOT_STEPS=['Router: deny internet egress for this TV, IPv4 and IPv6. A VLAN without internet is the surest way.',
 'If you need apps, allow only the streaming/CDN hosts you use; any Samsung service you allow can still be an update path.',
 'Log the TV’s DNS queries and flows before the next update window, so the exact endpoint is known.',
 'A firmware file on a USB stick still works for recovery; it needs no network.'];
function winNoRoot(id){
 var c=winCopy[id];
 if(id!=='firmware')return quickItem(id,c.title,c.desc,chip('Root required','partial'),'','<details><summary>What this changes</summary><p>'+esc(c.detail)+'</p></details>');
 return quickItem('firmware','Block firmware and software updates','',chip('Root required','partial'),'',
  '<p class="section-note">Stopping the update services needs root. Without root the only reliable block is the network: give this TV no internet access (IPv4 and IPv6), or put it on a network that cannot reach the internet. Blocking DNS alone is not enough.</p>'+
  '<ol class="fw-steps">'+FW_NO_ROOT_STEPS.map(function(t){return '<li>'+esc(t)+'</li>'}).join('')+'</ol>'+
  '<details><summary>What a firmware update can do</summary><p>Samsung is actively trying to block root with remote firmware updates: a patch can remove root and close the path Vetro uses. Turn this on as soon as root is available. The TV’s own Auto update setting does not stop the background update loop.</p></details>');
}
// Extra performance mode (performance-mode.js): closes apps left in the background, and the apps it never closes.
var perfData=null,perfBusy=false;
var PERF_LEGACY={motion:'Reduce motion',idleHome:'Close idle Samsung Home',telemetry:'Stop viewing-data collection',multiscreen:'Disable Multi View autostart',ambient:'Stop Ambient'};
function loadPerf(){return api('/performance').then(function(d){if(typeof d.on!=='boolean'||!Array.isArray(d.keepOpen))throw Error('Extra performance mode unreadable');perfData=d;quickReadAt.perf=Date.now();}).catch(function(e){perfData={error:e.message};}).finally(function(){renderQuick();});}
// The apps of the launcher's All apps page (the service reads its list), plus any already kept that the list lacks.
function keepOpenChoices(d){
 var seen={},out=[];
 (d.choices||[]).forEach(function(a){if(!seen[a.appId]){seen[a.appId]=1;out.push({appId:a.appId,name:a.name});}});
 (d.keepOpen||[]).forEach(function(id){if(!seen[id]){seen[id]=1;out.push({appId:id,name:id});}});
 return out.sort(function(x,y){return x.name.localeCompare(y.name)});
}
function perfItem(){
 var d=perfData,title='Extra performance mode';
 var desc='Closes apps left in the background for 15 minutes, sooner when memory runs low. It changes no other setting.';
 if(quickData.root===false)return quickItem('performance',title,desc,chip('Root required','partial'),'');
 if(!d)return quickItem('performance',title,desc,chip('Reading…'),'');
 if(d.error)return quickItem('performance',title,desc,chip(d.error,'partial'),'');
 var state=d.on?chip('On','on'):chip('Off');
 if(d.on&&d.closed)state+=chip('Closed '+d.closed+(d.closed===1?' app':' apps')+' since Vetro started');
 var legacy=(d.legacy||[]).map(function(k){return PERF_LEGACY[k]||k});
 var detail='<details><summary>What this changes</summary><p>Background apps are closed after '+d.idleMinutes+' minutes off screen, or the one idle longest after '+(d.lowIdleMinutes||2)+' minutes when the TV has less than '+d.lowMemoryMiB+' MiB available. A closed app starts from the beginning when you open it again, a few seconds slower.</p>'+
  '<p>Reduce motion, Close idle Samsung Home and the background services keep their own switches: this mode does not touch them.</p>'+
  (legacy.length?'<p>Turning it off also turns off '+esc(legacy.join(', '))+', which an earlier test build of this mode turned on, unless you changed them since.</p>':'')+'</details>';
 var apps=keepOpenChoices(d);
 var keep='<details><summary>Apps never closed ('+d.keepOpen.length+' chosen)</summary><p>Never closed in any case: the app on screen, apps that report playing sound, Vetro, the TV’s own apps and Samsung Home (it has its own switch). Tick the others to keep open.</p>'+
  (apps.length?'<div class="perf-keep">'+apps.map(function(a){return '<label><input type="checkbox" data-perf-keep="'+esc(a.appId)+'"'+(d.keepOpen.indexOf(a.appId)>=0?' checked':'')+(perfBusy?' disabled':'')+'> '+esc(a.name)+'</label>'}).join('')+'</div>':'<p class="section-note">The list comes from the launcher’s All apps page: it appears once the launcher has been on.</p>')+'</details>';
 return quickItem('performance',title,desc,state,switchMarkup('data-perf-switch',d.on,perfBusy||quickBusy||winsBusy||!!d.busy,title),detail+keep);
}
function setPerf(on){
 if(perfBusy||quickBusy||winsBusy)return;perfBusy=true;renderQuick();
 return runUiOperation('performance',(on?'':'Undo · ')+'Extra performance mode','Quick settings',null,function(mark){return api('/performance',{on:on}).then(function(d){
  perfData=d;quickReadAt.perf=Date.now();
  var msg='Extra performance mode '+(d.on?'on':'off')+'.'+(d.errors&&d.errors.length?' Not done: '+d.errors.join(' · ')+'.':'');
  mark(msg,'Checked on the TV');
  return {state:d.errors&&d.errors.length?'warning':'success',resultLabel:d.errors&&d.errors.length?'Partly done':'Checked on the TV',message:msg};
 })}).finally(function(){perfBusy=false;delete quickReadAt.wins;loadWins();renderQuick();});
}
function setKeepOpen(id,on){
 if(perfBusy||!perfData||perfData.error)return;var list=perfData.keepOpen.filter(function(x){return x!==id});if(on)list.push(id);perfBusy=true;renderQuick();
 return api('/performance',{keepOpen:list}).then(function(d){perfData=d;}).catch(function(e){perfData.error=e.message;}).finally(function(){perfBusy=false;renderQuick();});
}
function winItem(id){
 var mask=['remotesupport','delivery','wifipresence'].indexOf(id)>=0;
 // A mask switch shows only where the TV has its services (and with root: without it there is nothing to tell).
 if(mask&&(quickData.root===false||winState(id)==='unavailable'||!quickData.wins))return '';
 if(quickData.root===false)return winNoRoot(id);
 var c=winCopy[id],st=winState(id),w=quickData.wins&&quickData.wins.wins[id]||{},busy=quickBusy||winsBusy;
 var state=!quickData.wins?chip(quickData.winsError||'Reading…',quickData.winsError?'partial':''):st==='unknown'?chip(id==='tvstoreboot'?'TV-Store is not installed':'Not available on this TV','partial'):'';
 if(quickData.wins&&st==='on')state=chip(id==='ambient'?'Done · Ambient is stopped':id==='airplay'?'Done · AirPlay is stopped':id==='firmware'?'Done · updates are blocked':id==='quickboot'?'Done · boot starts earlier':id==='keyguides'?'Done · the guides count as seen':id==='tvstoreboot'?'Done · TV-Store starts with the TV':id==='remotesupport'?'Done · remote support cannot start':id==='delivery'?'Done · background delivery is blocked':id==='wifipresence'?'Done · Wi-Fi presence is stopped':'Done · Multi View starts when you open it','on');
 if(id==='telemetry'&&st==='on'&&w.dnsBlocked===false)state+=chip('Uploads can resume · turn on Enable DNS blocking','partial');
 if(id==='firmware'&&st==='on'&&w.standalone===true)state+=chip('Samsung asked for its update mode · removed again','partial');
 else if(id==='firmware'&&st==='on'&&w.dnsBlocked===false)state+=chip('Update servers reachable · turn on Enable DNS blocking','partial');
 if(st==='partial')state=chip('Partly done · '+winPartial(id,w),'partial');
 if(st==='off'&&w.running)state=chip('Running now','');
 var control=quickData.wins&&st&&st!=='unknown'?switchMarkup('data-win-switch="'+id+'"',st==='on',busy,c.title):'';
 return quickItem(id,c.title,c.desc,state,control,'<details><summary>What this changes</summary><p>'+esc(c.detail)+'</p></details>');
}
function hbbtvItem(){
 var h=hbbtvData,c=winCopy.hbbtv,state='',control='';
 if(!h)state=chip(quickData.hbbtvError||'Reading…',quickData.hbbtvError?'partial':'');
 else{
  var blocked=h.off&&!h.canRestore;
  if(h.off)state=chip('Done · HbbTV and its service are stopped','on');
  else if(h.valueOff)state=chip('Partly done · the menu says Off, but '+(h.running?'the app is still running':h.serviceRunning?'its service can start it again':!h.flag?'the relaunch brake is missing':h.appDisabled===false?'the app is not disabled yet':'its service is not disabled yet'),'partial');
  control=switchMarkup('data-hbbtv-disable',!!h.off,settingBusy||blocked||!!(uninstallView&&uninstallView.busy),c.title)+(blocked?'<p class="section-note">Vetro does not have the previous value. Turn HbbTV on from the TV menu.</p>':'');
 }
 return quickItem('hbbtv',c.title,c.desc,state,control,'<details><summary>What this changes</summary><p>'+esc(c.detail)+'</p></details>');
}
var quickTab='general';
function revealTab(tab){
 var list=tab&&tab.parentNode;
 if(!list||!tab.getBoundingClientRect||!(list.scrollWidth>list.clientWidth))return;
 var bounds=list.getBoundingClientRect(),rect=tab.getBoundingClientRect();
 if(rect.left<bounds.left+24)list.scrollLeft+=rect.left-bounds.left-24;
 else if(rect.right>bounds.right-24)list.scrollLeft+=rect.right-bounds.right+24;
}
function focusTab(tab){if(!tab||!tab.focus)return;tab.focus();revealTab(tab)}
function showQuickTab(id){quickTab=id;quickTabReads(id);document.querySelectorAll('[data-quick-tab]').forEach(function(b){var on=b.dataset.quickTab===id;b.setAttribute('aria-selected',on);b.tabIndex=on?0:-1;var p=$('quickPanel-'+b.dataset.quickTab);if(p)p.hidden=!on});revealTab($('qtab-'+id))}
$('quickTabs').onclick=function(e){var b=e.target.closest&&e.target.closest('[data-quick-tab]');if(b)showQuickTab(b.dataset.quickTab)};
// Keep removed apps removed (keep-removed.js): a global switch, in the General tab. The idea and the mechanism are zabique’s.
function keepItem(){
 var k=quickData.keep,title='Keep removed apps removed',n=k?k.packages.length:0,state='',control='',extra='';
 if(!k)state=chip(quickData.keepError||'Reading…',quickData.keepError?'partial':'');
 else{
  var src=k.last&&k.last.source&&k.last.source.error;
  state=k.enabled?chip('On · '+n+' app'+(n===1?'':'s')+' on the list','on'):chip(n?'Off · '+n+' app'+(n===1?'':'s')+' saved, not kept off':'Off');
  if(k.enabled&&src)state+=chip('Samsung’s list could not be updated · '+src,'partial');
  var back=k.history&&k.history.length?k.history[k.history.length-1]:null;
  if(back&&Array.isArray(back.allowed)&&back.allowed.length)state+=chip(back.allowed.join(', ')+' installed again · left installed, off the list');
  control=switchMarkup('data-keep-switch',k.enabled,quickBusy||winsBusy||keepBusy,title);
  extra=n?'<details><summary>'+n+' app'+(n===1?'':'s')+' on the list</summary><ul class="member-list">'+k.packages.map(function(id){return '<li><span class="small-mono">'+esc(id)+'</span><button data-keep-allow="'+esc(id)+'"'+(keepBusy?' disabled':'')+'>Allow again</button></li>'}).join('')+'</ul></details>':'';
 }
 return quickItem('keep-removed',title,'Apps you uninstall here or in Apps and processes stay off the TV. Install one again yourself and Vetro takes it off the list.',state,control,
  extra+'<details><summary>What this changes</summary><p>'+esc('Vetro adds listed apps to Samsung’s removal list, so Samsung does not put them back. Every 10 minutes it looks for listed apps that are installed again: those were installed by you, so they stay and leave the list. Only apps removed after you turn the switch on are added. Turning it off removes Vetro’s entries from Samsung’s list.')+'</p></details>');
}
var keepBusy=false;
function setKeep(action,packages){
 if(quickBusy||winsBusy||keepBusy)return;keepBusy=true;renderQuick();
 var label=action==='enable'?'Keep removed apps removed':action==='disable'?'Undo · Keep removed apps removed':'Allow removed app again';
 // The service answers {ok:false, enabled, packages} when the switch was saved but Samsung's list was not updated: api() throws on it, the state is in e.data.
 return runUiOperation('keep',label,'Quick settings',null,function(mark){return api('/keep-removed',{action:action,packages:packages}).then(null,function(e){var d=e&&e.data;if(!d||typeof d.enabled!=='boolean')throw e;if(!Array.isArray(d.packages))d.packages=quickData.keep&&quickData.keep.packages||[];d.ok=false;return d}).then(function(d){
  quickData.keep=d;quickReadAt.keep=Date.now();
  var message=action==='enable'?'On: apps you remove from now on stay off the TV.':action==='disable'?'Off: the ids Vetro added are taken out of Samsung’s list; the saved list of apps is kept.':'Allowed again: Samsung may install '+String((packages||[])[0]||'this app')+' again.';
  if(d.ok===false){var why=d.last&&d.last.source&&d.last.source.error||d.error||'Samsung’s list could not be updated';return {state:'warning',resultLabel:'Saved, not applied',message:message+' But '+why+'.'};}
  mark(message,'Checked on the TV');
  return {resultLabel:'Checked on the TV',message:message};
 })}).finally(function(){keepBusy=false;renderQuick();});
}
function loadKeep(){quickData.keepError=null;return api('/keep-removed').then(function(d){if(typeof d.enabled!=='boolean'||!Array.isArray(d.packages))throw Error('Keep removed unreadable');quickData.keep=d;quickReadAt.keep=Date.now();}).catch(function(e){quickData.keepError=e.message;}).finally(renderQuick);}
function renderQuick(){
 if(!$('quickTracking'))return;
 // Each group's state once per redraw, shared by the filters and the switch (markers never make a group unavailable); not kept.
 var states={},st=function(g){return states[g.id]||(states[g.id]=quickState(g,inventory,quickData.markers))};
 renderRestore();
 renderBackup();
 var d=quickData.dns;
 var dnsOn=!!(d&&d.enabled),dnsNoDomains=!!d&&!d.domains.length;
 var dns=quickItem('dns','Enable DNS blocking','Blocks the saved ad and tracking domains. DNS servers stay unchanged.',
  !d?chip('Reading…'):d.enabled&&!d.applied?chip('Saved as on, not applied','partial'):dnsOn?chip('Done · '+d.domains.length+' domain'+(d.domains.length===1?'':'s')+' blocked','on'):chip(dnsNoDomains?'No domains saved':d.domains.length+' domain'+(d.domains.length===1?'':'s')+' saved'),
  d?switchMarkup('data-dns-switch',dnsOn,quickBusy||uiOperationBusy.dns||dnsNoDomains&&!dnsOn,'Enable DNS blocking'):'',
  dnsNoDomains?'<div class="quick-actions"><button data-quick-open="dns">Add domains</button></div>':'');
 // Ambient: screend, Samsung’s screen daemon, is stopped around the kill so that it does not start the app again.
 // A group marked onlyInstalled (Vision AI: 2024 and later TVs only) shows only on a TV that has its apps.
 paint($('quickMemory'),hbbtvItem()+winItem('multiscreen')+winItem('ambient')+winItem('airplay')+quickGroups.filter(function(g){return g.section==='memory'&&!(g.onlyInstalled&&st(g).status==='unavailable')}).map(function(g){return groupItem(g,false,st(g))}).join(''));
 // Apps you don't use: only the ones on this TV; none on it, no group.
 var appGroups=quickGroups.filter(function(g){return g.section==='apps'&&st(g).status!=='unavailable'});
 $('quickAppsGroup').hidden=!appGroups.length;paint($('quickApps'),appGroups.map(function(g){return groupItem(g,true,st(g))}).join(''));
 paint($('quickKeep'),keepItem());
 renderUninstall();
 paint($('quickControl'),winItem('firmware')+winItem('delivery'));
 paint($('quickExperimental'),perfItem()+winItem('quickboot')+winItem('keyguides')+winItem('tvstoreboot'));
 paint($('quickTracking'),winItem('telemetry')+winItem('remotesupport')+winItem('wifipresence')+quickGroups.filter(function(g){return g.section==='tracking'}).map(function(g){return groupItem(g,false,st(g))}).join('')+dns);
 paint($('quickVoice'),quickGroups.filter(function(g){return g.section==='voice'}).map(function(g){return groupItem(g,false,st(g))}).join(''));
 renderSettings();
 var l=quickData.leftovers,files=l?l.files.filter(function(f){return f.isPackage}):[],extras=l&&l.extras||[],kinds=l&&l.extraKinds||{};
 var groups=[];if(files.length)groups.push({label:'Install packages',count:files.length,bytes:l.packageBytes,names:files.map(function(f){return {n:f.name,s:f.size}})});
 Object.keys(kinds).forEach(function(k){groups.push({label:kinds[k].label,count:kinds[k].count,bytes:kinds[k].bytes,names:extras.filter(function(f){return f.kind===k}).map(function(f){return {n:f.path.split('/').slice(-3).join('/'),s:f.size}})})});
 var total=groups.reduce(function(n,g){return n+g.bytes},0),items=groups.reduce(function(n,g){return n+g.count},0);
 var lstate=quickData.leftoversError?chip(quickData.leftoversError,'partial'):!l?chip('Reading…'):items?chip(items+' item'+(items===1?'':'s')+' · '+fileSize(total)+' can be cleared','partial'):chip('Nothing to clear');
 var free=l&&l.storageBefore?'<p>Free storage: '+memory(l.storageBefore.availableBytes)+'.</p>':'';
 var skipped=l&&l.appsUnreadable?'<p class="section-note">The list of running apps could not be read, so app caches and Prime Video pictures were left out.</p>':'';
 var listing=groups.length?'<details><summary>Show what would go</summary>'+groups.map(function(g){return '<h4>'+esc(g.label)+' · '+g.count+' · '+fileSize(g.bytes)+'</h4><ul class="member-list">'+g.names.slice(0,40).map(function(f){return '<li><span class="small-mono">'+esc(f.n)+'</span><span class="muted">'+fileSize(f.s)+'</span></li>'}).join('')+(g.names.length>40?'<li class="muted">and '+(g.names.length-40)+' more</li>':'')+'</ul>'}).join('')+'</details>':'';
 var confirm=leftoverConfirm&&items?'<div class="inline-confirm" role="group" aria-label="Confirm cleanup"><p><strong>Delete '+items+' item'+(items===1?'':'s')+' ('+fileSize(total)+')?</strong> '+groups.map(function(g){return esc(g.label)+': '+g.count}).join(' · ')+'. Installed apps and their data are not affected. You need the original file to install deleted packages again; apps rebuild their caches when you open them, so the first start can be slower.</p><div class="row"><button data-leftovers-cancel>Cancel</button><button class="primary" data-leftovers-confirm>Delete</button></div></div>':'';
 paint($('quickStorage'),'<div class="quick-item" data-quick-item="leftovers"><div><h3>Clear leftovers</h3><p>Deletes installer files, old network logs and caches of apps that are not running, never settings or logins.</p>'+free+skipped+'<div class="quick-state">'+lstate+'</div>'+listing+'<div class="quick-actions"><button data-leftovers-clear '+(items&&!quickBusy&&!winsBusy?'':'disabled')+'>Clear leftovers</button><button data-leftovers-refresh>Refresh</button></div></div>'+confirm+'</div>');
}
function loadLeftovers(){quickData.leftoversError=null;return api('/leftovers').then(function(d){if(!Array.isArray(d.files))throw Error('Staging folder unreadable');quickData.leftovers=d;quickReadAt.leftovers=Date.now();}).catch(function(e){quickData.leftoversError=e.message;}).finally(renderQuick);}
var winsSeq=0;
function loadWins(){var mine=++winsSeq;quickData.winsError=null;
 // Without root the wins cannot be read (503): the root agent is asked about first, and nothing privileged is called while it is down.
 // The first read waits for the page's own /status answer, so a TV without root is never asked for the wins at all.
 var first=quickData.root===false?api('/status').then(function(d){quickData.root=!!(d.agent&&d.agent.connected)}):quickData.root===null&&statusRead?statusRead:Promise.resolve();
 return first.then(function(){if(quickData.root===false)return;return api('/wins').then(function(d){if(!d.wins)throw Error('Quick wins unreadable');if(mine===winsSeq){quickData.wins=d;quickData.markers=d.markers||null;quickData.root=true;quickReadAt.wins=Date.now()}})}).catch(function(e){if(mine===winsSeq)quickData.winsError=e.message;}).finally(renderQuick);}
/* #135: AgingApp can leave db/FactoryApp/Aging at 1; the TV then starts the colour test at every boot. Shown only when it reads exactly 1. */
var factoryTestView={state:null,busy:false,message:''};
function renderFactoryTest(){var b=$('factoryTestBanner');if(!b)return;var v=factoryTestView,on=!!v.state&&v.state.active===true;
 if(!on&&!v.message){b.hidden=true;paint(b,'');return}
 b.hidden=false;
 paint(b,on?'<p><strong>The factory colour test is switched on.</strong> The TV starts Samsung’s AgingApp at every boot, and the volume bar may stay hidden. A factory reset may not clear it. Turn it off here, then restart the TV.</p>'+(v.message?'<p>'+esc(v.message)+'</p>':'')+'<div class="row"><button class="primary" data-factory-reset '+(v.busy?'disabled':'')+'>Turn off the factory test</button></div>':'<p>'+esc(v.message)+'</p>');
}
function loadFactoryTest(){return api('/factory-test').then(function(d){factoryTestView.state=d;quickReadAt.factory=Date.now()}).catch(function(){factoryTestView.state=null}).finally(renderFactoryTest)}
function resetFactoryTest(){
 if(factoryTestView.busy)return;factoryTestView.busy=true;factoryTestView.message='';renderFactoryTest();
 return runUiOperation('factory-test','Turn off the factory test','TV',null,function(mark){return api('/factory-test',{action:'reset'}).then(function(d){factoryTestView.state=d.after||null;factoryTestView.message=d.message;return {resultLabel:d.changed?'Checked on the TV':'No change',message:d.message}})})
  .then(function(ok){if(!ok&&!factoryTestView.message)factoryTestView.message='The factory test could not be turned off. Check the operation log, then try again.'}).finally(function(){factoryTestView.busy=false;renderFactoryTest()});
}
var pairingData=null,pairingError=null,pairingBusy=false,pairingConfirm=false,pairingStep=null,pairingMsg='';
// Pairing is automatic by default (since the republished 0.5.0): off until the TV app has been seen, then on. Turning it on from a browser that is not paired yet first pairs that browser with a
// code shown on the TV: if the TV cannot show the code, pairing stays off and nobody is locked out of the dashboard.
function renderPairingMode(){
 var d=pairingData,on=!!(d&&d.enabled),confirm='';
 var waiting=!!(d&&!on&&d.mode==='auto'),auto=!!(d&&on&&d.mode==='auto');
 var warning=d&&!on?'<p class="quick-callout" role="status">'+(waiting?'Pairing is waiting for the Vetro app on the TV. Until then, anyone':'Pairing is off. Anyone')+' on your home network can use the dashboard and API, including root commands, without a code. Turn it on if you do not trust everyone on your network.</p>':'';
 if(pairingConfirm==='off')confirm='<div class="inline-confirm" role="group" aria-label="Confirm turning pairing off"><p><strong>Turn pairing off?</strong> Anyone on your network can control the TV and run root commands without a code or token. Pairing stays off after restart. Paired devices are kept.</p><div class="row"><button data-pairing-cancel>Cancel</button><button class="primary" data-pairing-confirm>Turn pairing off</button></div></div>';
 else if(pairingConfirm==='on'&&d&&d.paired)confirm='<div class="inline-confirm" role="group" aria-label="Confirm turning pairing on"><p><strong>Turn pairing on?</strong> Browsers and scripts that are not paired will need a 6-digit code shown on the TV. This browser is already paired.</p><div class="row"><button data-pairing-cancel>Cancel</button><button class="primary" data-pairing-confirm>Turn pairing on</button></div></div>';
 else if(pairingConfirm==='on')confirm='<div class="inline-confirm" role="group" aria-label="Pair this browser, then turn pairing on"><p><strong>Turn pairing on?</strong> Enter the 6-digit code shown on the TV to pair this browser. If no code appears, open Vetro on the TV and try again.</p>'+
  (pairingStep?'<div class="row"><input id="pairingCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="000000" aria-label="Code shown on the TV"><button class="primary" data-pairing-code>Pair and turn on</button><button data-pairing-cancel>Cancel</button></div>':'<div class="row"><button class="primary" data-pairing-start>Show a code on the TV</button><button data-pairing-cancel>Cancel</button></div>')+
  (pairingMsg?'<p role="status" aria-live="polite">'+esc(pairingMsg)+'</p>':'')+'</div>';
 paint($('quickPairing'),'<div class="quick-item"><div><h3>Require pairing</h3><p>Browsers and scripts need a 6-digit code from the TV to use the dashboard and API.</p><div class="quick-state">'+(pairingError?chip(pairingError,'partial'):!d?chip('Reading…'):chip(on?(auto?'Pairing on (automatic)':'Pairing on'):waiting?'Pairing waiting for the TV':'Pairing off',on?'on':'warn'))+'<button data-pairing-refresh'+(pairingBusy?' disabled':'')+'>Refresh</button></div><details><summary>Automatic mode</summary><p>Pairing turns on after Vetro runs on the TV. On or Off overrides automatic mode. Paired devices stay paired.</p></details></div>'+switchMarkup('data-pairing-enabled',on,pairingBusy||!d||!!pairingError,'Require pairing')+'</div>'+warning+confirm);
}
function loadPairingMode(){return api('/pairing-mode').then(function(d){if(typeof d.enabled!=='boolean')throw Error('Pairing state unavailable');pairingData=d;pairingError=null;quickReadAt.pairing=Date.now();}).catch(function(e){pairingError=e.message;}).finally(renderPairingMode);}
function setPairingMode(enabled){
 if(pairingBusy)return;pairingBusy=true;pairingConfirm=false;pairingStep=null;pairingMsg='';renderPairingMode();
 return runUiOperation('pairing-mode',enabled?'Turn pairing on':'Turn pairing off','Dashboard access',null,function(mark){return api('/pairing-mode',{enabled:enabled}).then(function(d){if(d.enabled!==enabled)throw Error('Pairing mode was not confirmed');pairingData=d;var message=enabled?'Pairing on. Unpaired devices must pair with a code shown on the TV.':'Pairing off. Devices on your home network can use Vetro without a code.';mark(message,'Checked on the TV');return {resultLabel:'Checked on the TV',message:message};});}).finally(function(){pairingBusy=false;renderPairingMode();});
}
function startPairingOn(){
 pairingMsg='Asking the TV…';renderPairingMode();
 return api('/auth/pair',{name:((typeof navigator!=='undefined'&&navigator.platform)||'Browser')+' dashboard'}).then(function(d){pairingStep={id:d.id};pairingMsg='Enter the 6-digit code shown on the TV. It expires in '+d.expiresIn+' seconds.';},function(e){if(/already on the TV/.test(e.message))pairingStep={id:null};pairingMsg=e.message;}).finally(function(){renderPairingMode();var c=$('pairingCode');if(c&&c.focus)c.focus();});
}
function confirmPairingOn(code){
 return api('/auth/confirm',{id:pairingStep&&pairingStep.id,code:code}).then(function(){if(pairingData)pairingData.paired=true;pairingBusy=false;return setPairingMode(true);},function(e){pairingMsg=e.message;if(/start again/.test(e.message))pairingStep=null;renderPairingMode();});
}
var sdbData=null,sdbError=null,sdbBusy=false,sdbConfirm=false;
function renderSdbAccess(){
 var d=sdbData,can=d&&(d.available||d.enabled),on=d&&d.enabled;
 var state=sdbError?chip(sdbError,'partial'):!d?chip('Reading…'):d.active?chip('LAN access on · port '+d.port,'warn'):d.enabled?chip('Saved on · tunnel unavailable','partial'):chip('LAN access off');
 var confirm=sdbConfirm?'<div class="inline-confirm" role="group" aria-label="Confirm SDB access"><p>Allow developer access from your network? Any device that reaches this port can use SDB to install apps and run shell commands without a pairing code.</p><div class="row"><button data-sdb-cancel>Cancel</button><button class="primary" data-sdb-confirm>Enable LAN access</button></div></div>':'';
 paint($('quickSdb'),'<div class="quick-item"><div><h3>Allow SDB from the local network</h3><p>Turning it on improves compatibility with Apps2Samsung and TV-Store: they reach the TV on port '+esc(d&&d.port||26201)+'. Turning it off disconnects them.</p><div class="quick-state">'+state+'<button data-sdb-refresh'+(sdbBusy?' disabled':'')+'>Refresh</button></div></div>'+switchMarkup('data-sdb-access',!!on,sdbBusy||!can||!!sdbError,'Allow SDB from the local network')+'</div>'+confirm);
}
function loadSdbAccess(){return api('/sdb-access').then(function(d){if(typeof d.enabled!=='boolean'||typeof d.active!=='boolean')throw Error('SDB state unavailable');sdbData=d;sdbError=null;quickReadAt.sdb=Date.now();}).catch(function(e){sdbError=e.message;}).finally(renderSdbAccess);}
function setSdbAccess(on){
 if(sdbBusy)return;sdbBusy=true;sdbConfirm=false;renderSdbAccess();
 return runUiOperation('sdb-access',on?'Enable SDB LAN access':'Disable SDB LAN access','Developer access',null,function(mark){
  return api('/sdb-access',{enabled:on}).then(function(d){sdbData=d;if(d.enabled!==on||d.active!==on)throw Error('SDB access was not confirmed');var message=on?'SDB LAN access enabled.':'SDB LAN access off; network clients disconnected.';mark(message,'Checked on the TV');return {resultLabel:'Checked on the TV',message:message};});
 }).finally(function(){sdbBusy=false;return loadSdbAccess();});
}
var rebootState=null,rebootConfirm=false,rebootBusy=false;
function renderReboot(){
 var st=rebootState,busy=rebootBusy;
 var state=!st?chip('Ready'):st.phase==='wait'?chip('Restarting…','warn'):st.phase==='back'?chip('Back · root agent connected'):st.phase==='noroot'?chip('Back · root agent not connected yet','partial'):chip(st.message,'partial');
 var confirm=rebootConfirm?'<div class="inline-confirm" role="group" aria-label="Confirm restarting the TV"><p><strong>Restart the TV?</strong> It goes off for about two minutes. Anything you started by hand stops, and a Shard or an app that is not set to start with the TV does not come back by itself.</p><div class="row"><button data-reboot-cancel>Cancel</button><button class="primary" data-reboot-confirm>Restart the TV</button></div></div>':'';
 paint($('quickReboot'),'<div class="quick-item"><div><h3>Restart the TV</h3><p>A software restart through the root agent, useful to test what happens at start-up. The page waits for Vetro and the root agent to come back.</p><div class="quick-state">'+state+'</div></div><button data-reboot-ask'+(busy?' disabled':'')+'>Restart</button></div>'+confirm);
}
function waitForReboot(tries,wasDown){
 fetch('/status',{cache:'no-store',credentials:'same-origin'}).then(function(r){return r.json()}).then(function(d){
  if(!wasDown){if(tries>20){rebootState={phase:'fail',message:'The TV did not seem to restart. Check it, then try again.'};rebootBusy=false;renderReboot();return}throw Error('still up')}
  if(d&&d.agent&&d.agent.connected){rebootState={phase:'back'};rebootBusy=false;renderReboot();return}
  if(tries>80){rebootState={phase:'noroot'};rebootBusy=false;renderReboot();return}
  throw Error('no root yet');
 }).catch(function(e){
  var down=wasDown||e.message!=='still up'&&e.message!=='no root yet';
  if(tries>120){rebootState={phase:'fail',message:'Vetro has not answered for a long time. Check the TV.'};rebootBusy=false;renderReboot();return}
  setTimeout(function(){waitForReboot((tries||0)+1,down)},3000);
 });
}
function restartTv(){
 if(rebootBusy)return;rebootBusy=true;rebootConfirm=false;rebootState={phase:'wait'};renderReboot();
 return runUiOperation('reboot','Restart the TV','TV',null,function(mark){
  return api('/reboot',{confirm:true}).then(function(d){if(d.ok!==true)throw Error('The restart was not accepted');mark('Restart sent; waiting for the TV to come back.','Sent');setTimeout(function(){waitForReboot(0,false)},4000);return {resultLabel:'Sent',message:'Restart sent; waiting for the TV to come back.'};});
 }).then(function(ok){if(ok===false){rebootBusy=false;rebootState={phase:'fail',message:'The restart was not accepted. The operations list says why.'};renderReboot();}});
}
// Quick settings reads only what the tab on screen shows (each read runs commands on the TV), and not again within 30 s
// of a good answer. Refresh buttons and the switches read again at once; force (after Restore) forgets every answer.
var QUICK_FRESH_MS=30000,quickReadAt={},quickReading={};
var QUICK_TAB_READS={general:['leftovers','wins','sdb','reboot'],privacy:['wins','dns'],voice:[],memory:['hbbtv','wins'],uninstall:['uninstall','keep'],experimental:['wins','perf'],developer:['pairing']};
var QUICK_READERS={factory:loadFactoryTest,leftovers:loadLeftovers,wins:loadWins,dns:loadQuickDns,hbbtv:loadQuickHbbtv,uninstall:loadUninstall,keep:loadKeep,pairing:loadPairingMode,sdb:loadSdbAccess,reboot:renderReboot,perf:loadPerf};
function quickRead(k){
 if(quickReading[k]||quickReadAt[k]&&Date.now()-quickReadAt[k]<QUICK_FRESH_MS)return;
 quickReading[k]=true;Promise.resolve(QUICK_READERS[k]()).catch(function(){}).then(function(){quickReading[k]=false});
}
function quickTabReads(id){(QUICK_TAB_READS[id]||[]).forEach(quickRead)}
function loadQuickHbbtv(){return api('/hbbtv').then(function(d){if(!Number.isInteger(d.value))throw Error('HbbTV state unreadable');hbbtvData=d;quickData.hbbtvError=null;quickReadAt.hbbtv=Date.now();}).catch(function(e){quickData.hbbtvError=e.message;}).finally(renderQuick);}
function loadQuickDns(){return api('/dns').then(function(d){if(!Array.isArray(d.domains))throw Error('Filter state unreadable');dnsState(d);}).catch(function(){renderQuick();});}
function loadQuick(force){
 if(force)quickReadAt={};
 renderQuick();
 if(!inventory.length&&(appsState.state==='error'||appsState.state==='empty'))Promise.resolve(loadApps()).catch(function(){});
 quickRead('factory');   // its banner sits above every tab
 quickTabReads(quickTab);
}
function applyQuick(id,off){
 if(id==='samsung-home'&&launcherEnabled!==false)return;
 var g=quickGroups.filter(function(x){return x.id===id})[0];if(!g||quickBusy||winsBusy)return;quickBusy=true;quickConfirm=null;renderQuick();
 var read=false;   // a change that fails, or whose app list did not come back, reads the list again: the switch must show what the TV has
 return runUiOperation('quick',(off?'Disable ':'Enable ')+g.label,'Quick settings',null,function(mark){return api('/quick',{id:id,off:off}).then(function(d){
  var n=d.changed.length,parts=[g.label+(off?' disabled.':' enabled.'),n?n+' component'+(n===1?'':'s')+' '+(off?'disabled':'enabled')+'; the TV registry confirms it.':'Already in the requested state.'];
  if(off&&d.flagsCleared&&d.flagsCleared.length)parts.push('Start at boot and restart cleared on '+d.flagsCleared.length+' component'+(d.flagsCleared.length===1?'':'s')+'.');
  if(!off&&d.flagsRestored&&d.flagsRestored.length)parts.push('Start at boot and restart put back as they were on '+d.flagsRestored.length+' component'+(d.flagsRestored.length===1?'':'s')+'.');
  if(!off&&d.flagsNotRestored&&d.flagsNotRestored.length)parts.push('Could not put back the startup flags of '+d.flagsNotRestored.join(', ')+'; check them in Apps and processes.');
  if(d.stopped.length)parts.push(d.stopped.length+' running component'+(d.stopped.length===1?'':'s')+' stopped.');
  if(d.stopFailed.length)parts.push('Could not stop: '+d.stopFailed.join(', ')+'.');
  if(d.stillRunning&&d.stillRunning.length)parts.push('Still running after the stop: '+d.stillRunning.join(', ')+'.');
  if(d.stopUnconfirmed)parts.push('Running components could not be checked.');
  if(d.markers&&d.markers.units)parts.push(d.markers.ok?(off?'Samsung\u2019s own start-up block set for ':'Samsung\u2019s own start-up block removed for ')+d.markers.units+' background service'+(d.markers.units===1?'':'s')+'.':'Samsung\u2019s own start-up block could not be '+(off?'set':'removed')+' for every background service.');
  if(d.markerState)quickData.markers=Object.assign({},quickData.markers||{},d.markerState);
  if(d.settings)parts.push(d.settings.ok?(off?'The power-on setting is off.':'The power-on setting is back as it was.'):'The power-on setting could not be changed.');
  if(off&&g.microphone&&n)parts.push('Check Home and the remote before relying on this change.');
  if(off&&g.confirm&&n)parts.push('Map the Home key to your other launcher with the Remapper.');
  var message=parts.join(' ');mark(message,'Checked on the TV');
  return loadApps(false,true).then(function(){read=true;if(bootData)loadStartup();return {state:d.stopFailed.length||(d.stillRunning&&d.stillRunning.length)||(d.markers&&!d.markers.ok)||(d.settings&&!d.settings.ok)||(d.flagsNotRestored&&d.flagsNotRestored.length)?'warning':'success',resultLabel:'Checked on the TV',message:message}});
 })}).finally(function(){quickBusy=false;renderQuick();if(!read)loadApps(true);});
}
function setHbbtv(on){
 if(!hbbtvData||settingBusy)return;var off=!on,expected=hbbtvData.value;settingBusy=true;renderQuick();
 return runUiOperation('settings',off?'Disable HbbTV':'Enable HbbTV','HbbTV',null,function(mark){return api('/hbbtv',{off:off,expected:expected}).then(function(d){if(d.off!==off||!Number.isInteger(d.value))throw Error('HbbTV state not confirmed');hbbtvData=d;var message='HbbTV '+(off?'off':'on')+'. '+(d.changed===false?'Already in the requested state. ':'')+'Menu value '+expected+' → '+d.value+' read back'+(off?'; the app and its service are stopped':'; the service and the app were started')+'. Check the red button on the TV.';mark(message,'Checked on the TV');return {resultLabel:'Checked on the TV',message:message}}).catch(function(e){return api('/hbbtv').then(function(d){if(Number.isInteger(d.value))hbbtvData=d}).catch(function(){}).then(function(){throw e})})}).finally(function(){settingBusy=false;renderQuick();renderPrivacy();if(currentPanel==='tvsettings'&&privacyData)loadPrivacy();});
}
var winsBusy=false;
function winMessage(id,on,d){
 if(d.changed===false)return winCopy[id].title+': already in the requested state.';
 if(id==='firmware')return on?(d.guard===false?'Updates blocked: the update services are stopped and kept from starting, but the guard against Samsung’s update mode did not start; it is tried again at the next restart.':'Updates blocked: firmware, app and system updates are stopped, Samsung’s update mode is kept off, and they stay off after every restart.')+(d.dns==='saved'?' The update servers are in the DNS list; turn on Enable DNS blocking to block them.':d.dns==='failed'?' The update servers could not be added to the DNS list.':''):('Updates allowed again'+(d.value!=null?'; Auto update is '+(d.value?'on':'off')+' in the TV menu':'')+'.');
 if(id==='keyguides')return 'Remote key guides '+(on?'hidden: they count as seen now and after every restart.':'back: Samsung shows them again.');
 if(id==='tvstoreboot')return on?'TV-Store\u2019s service starts with the TV from the next restart'+(d.wrote?': the flag was off and is on now.':': the flag was on already.'):'Keep TV-Store running with the TV is off'+(d.wrote?': the flag is back the way the firmware had it.':'.');
 if(id==='airplay')return 'AirPlay '+(on?'disabled: the receiver stays off after a restart.':'back on: the receiver has restarted.');
 if(id==='multiscreen')return 'Multi View autostart '+(on?'disabled: Multi View is stopped':'back on')+' (read back). '+(on?'Multi View still opens on demand.':'It loads again at the next restart.');
 return 'Ambient autostart '+(on?'disabled: the app is stopped and will be stopped after each restart':'back on: Ambient has started')+'.';
}
function setWin(id,on){
 if(quickBusy||winsBusy||!winCopy[id])return;winsBusy=true;renderQuick();
 // Success is said only when the TV reports the state asked for; a partial or unknown state is a warning. A change that fails reads the switches again.
 // The viewing-data switch also adds or removes a host in the saved DNS list: that list is read again too.
 var want=on?'on':'off',read=false;
 return runUiOperation('wins',(on?'':'Undo · ')+winCopy[id].title,'Quick settings',null,function(mark){return api('/wins',{id:id,on:on}).then(function(d){
  if(!d.status||d.status===want)mark(winMessage(id,on,d),'Checked on the TV');
  return api('/wins').then(function(w){winsSeq++;quickData.wins=w;quickData.markers=w.markers||null;quickReadAt.wins=Date.now();read=true;
   var now=w.wins&&w.wins[id]||{},st=d.status||now.status;
   if(!st||st===want)return {resultLabel:'Checked on the TV',message:winMessage(id,on,d)};
   return {state:'warning',resultLabel:st==='partial'?'Partly done':'Not confirmed',message:winCopy[id].title+': '+(st==='partial'?'partly done · '+winPartial(id,now.status?now:d):st==='unknown'?'the state could not be read back':'the TV did not keep the change')+'.'};
  });
 })}).finally(function(){winsBusy=false;renderQuick();if(!read)loadWins();if(id==='telemetry'){delete quickReadAt.dns;loadQuickDns();}});
}
function setDns(on){
 if(!quickData.dns||uiOperationBusy.dns)return;
 // The saved list can change behind the page (the viewing-data switch adds a host to it): send the list the TV holds now.
 return runUiOperation('dns',on?'Turn on DNS blocking':'Turn off DNS blocking','TV hosts',null,function(mark){return api('/dns').then(function(now){if(!Array.isArray(now.domains)||!Array.isArray(now.resolvers))throw Error('Filter state unreadable');quickData.dns=now;quickReadAt.dns=Date.now();return api('/dns',{action:'apply',enabled:on,domains:now.domains})}).then(function(r){if(r.enabled!==on||on&&!r.applied){if(Array.isArray(r.domains)&&Array.isArray(r.resolvers))dnsState(r);throw Error('Filter state not confirmed');}dnsState(r);var message='DNS blocking '+(on?'on · '+r.domains.length+' domains applied on the TV.':'off.');mark(message,'Checked on the TV');return {resultLabel:'Checked on the TV',message:message}})}).finally(function(){if(quickData.dns)dnsState(quickData.dns);else renderQuick();});
}
function clearLeftovers(){
 if(quickBusy||winsBusy)return;
 leftoverConfirm=false;quickBusy=true;renderQuick();
 return runUiOperation('leftovers','Clear leftovers','TV storage',null,function(mark){return api('/leftovers',{action:'clear'}).then(function(d){
  var n=d.deleted.length+d.extrasDeleted.length,bad=d.failed.length+d.extrasFailed.length;
  var message=n?n+' item'+(n===1?'':'s')+' deleted, '+fileSize(d.freedBytes)+' freed.':'Nothing to delete.';
  if(bad)message+=' '+bad+' could not be deleted.';
  if(d.appsUnreadable)message+=' Skipped app caches and Prime Video pictures. Could not read running apps.';
  if(d.storageBefore&&d.storageAfter)message+=' Free storage: '+memory(d.storageBefore.availableBytes)+' → '+memory(d.storageAfter.availableBytes)+'.';
  mark(message,'Checked on the TV');quickData.leftovers=d;
  return {state:bad||d.errors.length?'warning':'success',resultLabel:'Checked on the TV',message:message};
 })}).finally(function(){quickBusy=false;renderQuick();});
}
$('quick').onchange=function(e){var x=e.target,ds=x.dataset||{};
 if(ds.pairingEnabled!=null){if(pairingBusy)return;pairingConfirm=x.checked?'on':'off';pairingStep=null;pairingMsg='';x.checked=!x.checked;renderPairingMode();return}
 if(ds.sdbAccess!=null){if(sdbBusy)return;if(x.checked){x.checked=false;sdbConfirm=true;renderSdbAccess();return}return setSdbAccess(false);}
 if(ds.backupFile!=null){var bf=x.files&&x.files[0];x.value='';if(bf)loadBackupFile(bf);return}
 if(ds.quickToggle!=null){var g=quickGroups.filter(function(y){return y.id===ds.quickToggle})[0];if(x.checked&&g&&(g.microphone||g.confirm)){x.checked=false;quickConfirm=g.id;renderQuick();var c=document.querySelector('[data-quick-confirm]');if(c)c.focus();return}return applyQuick(ds.quickToggle,x.checked);}
 if(ds.hbbtvDisable!=null)return setHbbtv(!x.checked);
 if(ds.winSwitch!=null)return setWin(ds.winSwitch,x.checked);
 if(ds.perfSwitch!=null)return setPerf(x.checked);
 if(ds.perfKeep!=null)return setKeepOpen(ds.perfKeep,x.checked);
 if(ds.keepSwitch!=null)return setKeep(x.checked?'enable':'disable');
 if(ds.dnsSwitch!=null)return setDns(x.checked);
};
$('quick').onclick=function(e){
 if(e.target.dataset&&e.target.dataset.pairingRefresh!=null)return loadPairingMode();
 if(e.target.dataset&&e.target.dataset.pairingCancel!=null){pairingConfirm=false;pairingStep=null;pairingMsg='';renderPairingMode();return}
 if(e.target.dataset&&e.target.dataset.pairingConfirm!=null)return setPairingMode(pairingConfirm==='on');
 if(e.target.dataset&&e.target.dataset.pairingStart!=null)return startPairingOn();
 if(e.target.dataset&&e.target.dataset.pairingCode!=null){var pc=$('pairingCode');return confirmPairingOn(pc?pc.value:'');}
 if(e.target.dataset&&e.target.dataset.sdbRefresh!=null)return loadSdbAccess();
 if(e.target.dataset&&e.target.dataset.sdbCancel!=null){sdbConfirm=false;renderSdbAccess();return}
 if(e.target.dataset&&e.target.dataset.rebootAsk!=null){rebootConfirm=true;renderReboot();return}
 if(e.target.dataset&&e.target.dataset.rebootCancel!=null){rebootConfirm=false;renderReboot();return}
 if(e.target.dataset&&e.target.dataset.rebootConfirm!=null)return restartTv();
 if(e.target.dataset&&e.target.dataset.sdbConfirm!=null)return setSdbAccess(true);var b=e.target.closest?e.target.closest('button'):null;if(!b)return;var ds=b.dataset;
 if(ds.quickCancel!=null){var id=quickConfirm;quickConfirm=null;renderQuick();var s=document.querySelector('[data-quick-toggle="'+id+'"]');if(s)s.focus();return}
 if(ds.quickConfirm!=null)return applyQuick(ds.quickConfirm,true);
 if(ds.quickApp!=null)return detail(ds.quickApp);
 if(ds.quickGoto!=null){showQuickTab(ds.quickGoto);focusTab($('qtab-'+ds.quickGoto));return}
 if(ds.uninstallRetry!=null)return loadUninstall();
 if(ds.uninstallAsk!=null){if(quickBusy||uiOperationBusy.uninstall)return;uninstallView.confirm=ds.uninstallAsk;uninstallView.result=null;renderUninstall();var uc=document.querySelector('[data-uninstall-cancel]');if(uc)uc.focus();return}
 if(ds.uninstallCancel!=null){var ui=uninstallView.confirm;uninstallView.confirm=null;renderUninstall();var ub=document.querySelector('[data-uninstall-ask="'+ui+'"]');if(ub)ub.focus();return}
 if(ds.uninstallConfirm!=null)return uninstallApp(ds.uninstallConfirm);
 if(ds.keepAllow!=null)return setKeep('allow',[ds.keepAllow]);
 if(ds.quickOpen!=null)return switchPanel(ds.quickOpen);
 if(ds.leftoversClear!=null){leftoverConfirm=true;renderQuick();var c=document.querySelector('[data-leftovers-confirm]');if(c)c.focus();return}
 if(ds.leftoversCancel!=null){leftoverConfirm=false;renderQuick();return}
 if(ds.leftoversConfirm!=null)return clearLeftovers();
 if(ds.leftoversRefresh!=null)return loadLeftovers();
 if(ds.factoryReset!=null)return resetFactoryTest();
 if(ds.restoreReview!=null)return loadRestorePlan();
 if(ds.restoreAsk!=null){restoreView.confirm=true;renderRestore();var rc=document.querySelector('[data-restore-confirm]');if(rc)rc.focus();return}
 if(ds.restoreCancel!=null){restoreView.confirm=false;renderRestore();return}
 if(ds.restoreConfirm!=null)return runRestore();
 if(ds.eraseAsk!=null){restoreView.eraseConfirm=true;renderRestore();var ec=document.querySelector('[data-erase-confirm]');if(ec)ec.focus();return}
 if(ds.eraseCancel!=null){restoreView.eraseConfirm=false;renderRestore();return}
 if(ds.eraseConfirm!=null)return eraseVetroData();
 if(ds.backupSave!=null)return saveBackup();
 if(ds.backupAsk!=null){backupView.confirm=true;renderBackup();var bc=document.querySelector('[data-backup-confirm]');if(bc)bc.focus();return}
 if(ds.backupCancel!=null){backupView.confirm=false;renderBackup();var ba=document.querySelector('[data-backup-ask]');if(ba)ba.focus();return}
 if(ds.backupConfirm!=null)return runBackup();
 if(ds.appsRetry!=null)return loadApps(true);
};

// --- Quick settings → Uninstall (quick-uninstall.js): the service sends only what this TV has and allows; the page shows it as it is. ---
var uninstallView={items:null,error:null,loading:false,confirm:null,busy:null,result:null};
function uninstallSize(n){return typeof n!=='number'||!(n>0)?'':n<1048576?Math.max(1,Math.round(n/1024))+' KB':Math.round(n/1048576)+' MB'}
function loadUninstall(){
 if(uninstallView.busy)return;uninstallView.loading=true;uninstallView.error=null;renderUninstall();
 return api('/quick/uninstall').then(function(d){if(d.error)throw Error(d.error);if(!Array.isArray(d.items))throw Error('The list could not be read.');uninstallView.items=d.items;quickReadAt.uninstall=Date.now()}).catch(function(e){uninstallView.error=e.message}).finally(function(){uninstallView.loading=false;renderUninstall()});
}
function renderUninstall(){
 var box=$('quickUninstall');if(!box)return;var v=uninstallView,items=v.items,r=v.result,html='';
 if(v.error)html='<div class="alert-row" role="alert"><p>'+esc(v.error)+'</p><button type="button" data-uninstall-retry>Retry</button></div>';
 else if(!items)html='<p class="section-note">Reading the TV…</p>';
 else{
  var here=r&&items.some(function(it){return it.id===r.id});
  if(r&&r.ok)html+='<p class="section-note" role="status">'+esc(r.label)+' uninstalled.</p>';
  else if(r&&!here)html+='<div class="alert-row" role="status"><p>'+esc(r.label+': '+r.error+(r.part?' '+r.part:''))+'</p></div>';
  if(!items.length)html+='<p class="section-note">No apps available to uninstall here. <button type="button" class="link-button" data-quick-open="apps">Apps and processes</button> lists every app.</p>';
  else html+='<div class="uninstall-list">'+items.map(function(it){
   var size=uninstallSize(it.size),busy=v.busy===it.id,lock=!!v.busy||quickBusy||winsBusy||keepBusy||!!uiOperationBusy.restore;
   var err=r&&!r.ok&&r.id===it.id?'<p class="row-error" role="status">'+esc(r.error)+(r.part?' '+esc(r.part):'')+'</p>':'';
   var control=busy?'<span class="uninstall-busy" role="status">Uninstalling…</span>':'<button type="button" data-uninstall-ask="'+esc(it.id)+'"'+(lock?' disabled':'')+'>Uninstall</button>';
   var confirm=v.confirm===it.id&&!busy?'<div class="inline-confirm" role="group" aria-label="Confirm uninstalling '+esc(it.label)+'"><p><strong>Uninstall '+esc(it.label)+'?</strong> It is deleted from the TV'+(size?', freeing '+size:'')+'. To have it again, install it from Samsung’s Apps.</p><div class="row"><button type="button" data-uninstall-cancel>Cancel</button><button type="button" class="primary" data-uninstall-confirm="'+esc(it.id)+'">Uninstall '+esc(it.label)+'</button></div></div>':'';
   return '<div class="quick-item" data-quick-item="uninstall-'+esc(it.id)+'"><div class="uninstall-app">'+icon({name:it.label,appId:it.appId,iconPath:!!it.appId,show:true})+'<div><h3>'+esc(it.label)+(size?' <small>'+size+'</small>':'')+'</h3>'+(it.disabled?'<div class="quick-state"><span class="chip">Disabled</span></div>':'')+(it.note?'<p>'+esc(it.note)+'</p>':'')+err+'</div></div>'+control+confirm+'</div>';
  }).join('')+'</div>';
 }
 replaceControls(box,html,['data-uninstall-ask','data-uninstall-cancel','data-uninstall-confirm','data-uninstall-retry']);
}
function uninstallApp(id){
 var it=(uninstallView.items||[]).filter(function(x){return x.id===id})[0];if(!it||uninstallView.busy)return;
 if(quickBusy||winsBusy||keepBusy||uiOperationBusy.restore||uiOperationBusy.uninstall){say('Wait for the current action to finish.');return}
 var label=it.label,total=(it.packages||[]).length||1,answered=false;
 uninstallView.confirm=null;uninstallView.result=null;uninstallView.busy=id;quickBusy=true;renderQuick();
 // A minute per package can pass on a slow TV: never less time than the page gives its longest call.
 var ac=typeof AbortController==='function'?new AbortController():null,timer=ac?setTimeout(function(){ac.abort()},Math.max(API_TIMEOUT_MS,total*60000+30000)):null;
 return runUiOperation('uninstall','Uninstall '+label,'Quick settings',null,function(mark){
  return fetch('/quick/uninstall',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id}),signal:ac?ac.signal:undefined}).then(function(res){return res.json().then(function(d){return {ok:res.ok,d:d||{}}})}).then(function(x){
   var d=x.d;if(Array.isArray(d.items)){answered=true;uninstallView.items=d.items;}
   if(x.ok&&d.ok){var m=label+' uninstalled.';uninstallView.result={id:id,label:label,ok:true};mark(m,'Uninstalled');return {resultLabel:'Uninstalled',message:m}}
   var n=Array.isArray(d.removed)?d.removed.length:0,part=n?'Part of it was removed ('+n+' of '+total+').':'',error=d.error||'The uninstall failed.';
   uninstallView.result={id:id,label:label,ok:false,error:error,part:part};
   return {state:'warning',resultLabel:n?'Partly uninstalled':'Not uninstalled',message:error+(part?' '+part:'')};
  },function(e){
   var error=e&&e.name==='AbortError'?'The TV timed out. Check the refreshed list before retrying.':e.message;
   uninstallView.result={id:id,label:label,ok:false,error:error,part:''};throw Error(error);
  });
 // The answer carries the list as it is afterwards; without it the list is read again. The Keep removed count can change too.
 }).finally(function(){if(timer)clearTimeout(timer);uninstallView.busy=null;quickBusy=false;renderQuick();if(!answered)loadUninstall();loadKeep();
  Promise.resolve(loadApps(true)).catch(function(){});Promise.resolve(loadDock()).catch(function(){});});
}
// Holding Enter on Uninstall must not go on to confirm: a repeated key never presses the confirmation.
document.addEventListener('keydown',function(e){var t=e.target;if(e.repeat&&t&&t.getAttribute&&t.getAttribute('data-uninstall-confirm')!==null)e.preventDefault()});
// --- Restore the TV and Remove Vetro: the plan comes from the service (restore.js); nothing changes until it is confirmed. ---
function restoreChip(state){return state==='changed'?chip('Will be put back','partial'):state==='manual'?chip('Do this yourself','partial'):state==='unknown'?chip('Could not be read','partial'):chip('As before','on')}
function renderRestore(){
 if(!$('quickRestore'))return;
 var v=restoreView,p=v.plan,busy=quickBusy||uiOperationBusy.restore||v.loading;
 var html='<p class="section-note">Restores the changes Vetro recorded after you confirm.</p>';
 if(v.error)html+='<p class="section-note">'+esc(v.error)+'</p>';
 if(p){
  var open=p.items.filter(function(i){return i.state!=='clean'}),clean=p.items.filter(function(i){return i.state==='clean'});
  if(open.length)html+='<ul class="member-list">'+open.map(function(i){return '<li><span><strong>'+esc(i.label)+(i.count?' · '+i.count:'')+'</strong><br><span class="muted">'+esc(i.state==='unknown'?(i.error||'Unavailable'):i.detail)+'</span></span>'+restoreChip(i.state)+'</li>'}).join('')+'</ul>';
  else html+='<p class="section-note">No recorded changes are left to put back.</p>';
  if(clean.length)html+='<details><summary>'+clean.length+' item'+(clean.length===1?'':'s')+' already as before</summary><ul class="member-list">'+clean.map(function(i){return '<li><span>'+esc(i.label)+'</span>'+restoreChip('clean')+'</li>'}).join('')+'</ul></details>';
  html+='<details><summary>What Vetro cannot put back</summary><ul class="member-list">'+p.notes.map(function(n){return '<li><span>'+esc(n)+'</span></li>'}).join('')+'</ul></details>';
 }
 var r=v.result;
 if(r)html+='<h4>Last restore</h4><ul class="member-list">'+r.steps.filter(function(s){return s.status!=='skipped'}).map(function(s){return '<li><span><strong>'+esc(s.label)+'</strong><br><span class="muted">'+esc(s.message)+'</span></span>'+chip(s.status==='done'?'Done':s.status==='manual'?'Do this yourself':'Failed',s.status==='done'?'on':'partial')+'</li>'}).join('')+'</ul>'+(r.complete?'':'<p class="section-note">Some steps failed. Review what remains before retrying.</p>');
 var pending=p?p.pending:0;
 if(v.confirm&&pending)html+='<div class="inline-confirm" role="group" aria-label="Confirm restore"><p><strong>Restore '+pending+' item'+(pending===1?'':'s')+'?</strong> Restores Samsung Home, restarts services Vetro stopped and ends DNS blocking. Vetro keeps running and keeps your settings. It checks each step and continues if one fails.</p><div class="row"><button class="primary" data-restore-confirm>Restore everything</button><button data-restore-cancel>Cancel</button></div></div>';
 else html+='<div class="quick-actions"><button data-restore-review '+(busy?'disabled':'')+'>'+(p?'Review again':'Review what will change')+'</button>'+(pending?'<button class="primary" data-restore-ask '+(busy?'disabled':'')+'>Restore everything…</button>':'')+'</div>';
 paint($('quickRestore'),html);
 renderRemove();
}
function renderRemove(){
 if(!$('quickRemove'))return;
 var v=restoreView,p=v.plan,ready=!!p&&p.pending===0,busy=quickBusy||uiOperationBusy.restore,stepsOpen=$('removeSteps')&&$('removeSteps').open;
 var unread=p?p.items.filter(function(i){return i.state==='unknown'}).map(function(i){return i.label}):[];
 var html='<p class="section-note">Restore the TV first. If a step fails, you can still delete Vetro in step 3.</p><details class="removal-steps" id="removeSteps"'+(stepsOpen?' open':'')+'><summary id="removeStepsToggle">Removal steps</summary><ol class="steps">'
  +'<li><strong>Optional: remove Vetro’s saved data.</strong> Deletes restore values, Remapper rules, MQTT settings, Shards and paired browsers after a restore. This cannot be undone.</li>'
  +'<li><strong>Restart the TV.</strong> This clears the temporary changes and reloads Home.</li>'
  +'<li><strong>Remove the app on the TV.</strong> Open <em>Apps</em>, open settings, select Vetro and choose <em>Delete</em>. Menu names vary by model and year.</li>'
  +'<li><strong>Or with Apps2Samsung.</strong> If the TV menu lacks Delete, use Apps2Samsung on desktop or Android.</li>'
  +'<li><strong>Developer Mode.</strong> If you turned it on only for Vetro, switch it off, or change <em>Host PC IP</em> back, in the same Apps screen.</li>'
  +'<li><strong>Home Assistant.</strong> If you used Home Assistant, delete the TV device there to remove its sensors and controls.</li></ol></details>';
 if(v.erased)html+='<p class="section-note">Vetro’s saved data was removed'+(v.erased.left?' (a few items could not be deleted)':'')+'. Vetro keeps running until you remove the app; browsers stay paired until it restarts.</p>';
 else if(v.eraseConfirm&&ready)html+='<div class="inline-confirm" role="group" aria-label="Confirm removing the data"><p><strong>Delete Vetro’s saved data on the TV?</strong> Deletes restore values, settings, rules, Shards and pairings for good. The launcher is off and recorded changes are restored.'+(unread.length?' <strong>Could not be checked: '+esc(unread.join(', '))+'.</strong> If Vetro changed them, the values needed to restore them will be lost.':'')+'</p><div class="row"><button class="primary" data-erase-confirm>Delete the data</button><button data-erase-cancel>Cancel</button></div></div>';
 else html+='<div class="quick-actions"><button data-erase-ask '+(ready&&!busy?'':'disabled')+'>Remove Vetro’s saved data…</button></div>'+(ready?'':'<p class="section-note">Available after restore. You can delete the app from the TV at any time.</p>');
 replaceControls($('quickRemove'),html,['id','data-erase-ask','data-erase-cancel','data-erase-confirm']);
}
function loadRestorePlan(){
 restoreView.error=null;restoreView.loading=true;renderRestore();
 return api('/restore').then(function(d){restoreView.plan=d}).catch(function(e){restoreView.error=e.message}).finally(function(){restoreView.loading=false;renderRestore()});
}
function runRestore(){
 if(quickBusy||winsBusy||keepBusy||uiOperationBusy.restore){say('Wait for the current action to finish.');return}
 restoreView.confirm=false;quickBusy=true;renderRestore();
 return runUiOperation('restore','Restore the TV','TV',null,function(mark){return api('/restore',{action:'run'}).then(function(d){
  restoreView.result=d;
  var done=d.steps.filter(function(s){return s.status==='done'}).length,bad=d.steps.filter(function(s){return s.status==='failed'}).length;
  var message=done+' step'+(done===1?'':'s')+' done'+(bad?', '+bad+' failed':'')+'.'+(d.complete?' Every recorded change is put back.':' Review again to see what is left.');
  mark(message,'Checked on the TV');
  return Promise.all([api('/restore').then(function(plan){restoreView.plan=plan}).catch(function(){}),loadApps(false,true)]).then(function(){return {state:d.complete?'success':'warning',resultLabel:'Checked on the TV',message:message}});
 })}).finally(function(){quickBusy=false;loadQuick(true)});
}
function eraseVetroData(){
 if(quickBusy||winsBusy||keepBusy||uiOperationBusy.restore){say('Wait for the current action to finish.');return}
 restoreView.eraseConfirm=false;quickBusy=true;renderRestore();
 return runUiOperation('restore','Remove Vetro’s saved data','TV',null,function(mark){return api('/restore',{action:'erase'}).then(function(d){
  restoreView.erased=d;var message='Vetro’s saved data was removed.';mark(message,'Removed');return {resultLabel:'Removed',message:message};
 })}).finally(function(){quickBusy=false;renderRestore()});
}
// --- Save settings / Load settings (settings-backup.js): the service reads the file and says what would change; the page then
// makes those requests itself, one at a time, the same ones its own switches make. Nothing changes until Apply is confirmed. ---
var backupView={plan:null,name:'',error:null,note:'',confirm:false,result:null,busy:false};
var BACKUP_LABELS={launcher:'Launcher',tuner:'Vetro TV Tuner',remapper:'Remapper',essentials:'Essential settings',performance:'Extra performance mode',keepRemoved:'Keep removed apps removed',quickSettings:'Quick settings',dns:'DNS blocking',mqtt:'MQTT',shards:'Shards'};
function backupNames(list){return list.map(function(n){return BACKUP_LABELS[n]||n}).join(', ')}
function renderBackup(){
 if(!$('quickBackup'))return;
 var v=backupView,p=v.plan,busy=v.busy||quickBusy,n=p?p.steps.length:0;
 var html='<p class="section-note">Exports your Vetro choices to a file, to import them after a firmware update, a reset or on another TV. Importing first lists what would change; nothing changes until you apply it. The file has your MQTT server and user name, Remapper rules and blocked domains, never passwords or pairing: keep it private.</p>'
  +'<div class="quick-actions"><button data-backup-save '+(busy?'disabled':'')+'>Export settings file</button><label class="file-pick file-button"><input type="file" accept=".json,application/json" data-backup-file'+(busy?' disabled':'')+'><span>Import settings file</span></label></div>';
 if(v.note)html+='<p class="section-note" role="status">'+esc(v.note)+'</p>';
 if(v.error)html+='<p class="section-note" role="alert">'+esc(v.error)+'</p>';
 if(p){
  html+='<h4>'+esc(v.name||'Settings file')+(p.appVersion?' · Vetro '+esc(p.appVersion):'')+(p.savedAt?' · '+esc(p.savedAt.slice(0,10)):'')+'</h4>';
  if(n)html+='<ul class="member-list">'+p.steps.map(function(s){return '<li><span><strong>'+esc(s.label)+'</strong><br><span class="muted">'+esc(BACKUP_LABELS[s.section]||s.section)+'</span></span>'+chip(s.confirm?'Switches apps off':'Will change','partial')+'</li>'}).join('')+'</ul>';
  else html+='<p class="section-note">Nothing to change: this TV already has these settings'+(p.blocked.length||p.skipped.length?', apart from what is listed below':'')+'.</p>';
  var other=p.blocked.map(function(b){return [b,'Needs root']}).concat(p.skipped.map(function(b){return [b,'Not loaded']}));
  if(other.length)html+='<details'+(n?'':' open')+'><summary>'+other.length+' item'+(other.length===1?'':'s')+' not loaded</summary><ul class="member-list">'+other.map(function(o){return '<li><span><strong>'+esc(o[0].label)+'</strong><br><span class="muted">'+esc(o[0].reason)+'</span></span>'+chip(o[1],'partial')+'</li>'}).join('')+'</ul></details>';
  if(p.dropped.length)html+='<p class="section-note">Not readable in the file: '+esc(backupNames(p.dropped))+'.</p>';
  if(p.notRead.length)html+='<p class="section-note">Not in the file (the TV it came from could not read them): '+esc(backupNames(p.notRead))+'.</p>';
  var off=p.steps.filter(function(s){return s.confirm}).length;
  if(v.confirm&&n)html+='<div class="inline-confirm" role="group" aria-label="Confirm loading the settings"><p><strong>Apply '+n+' change'+(n===1?'':'s')+'?</strong> Vetro makes them one at a time and continues if one fails.'+(off?' <strong>This switches off '+off+' Quick settings group'+(off===1?'':'s')+' on this TV.</strong>':'')+'</p><div class="row"><button class="primary" data-backup-confirm>Apply</button><button data-backup-cancel>Cancel</button></div></div>';
  else if(n)html+='<div class="quick-actions"><button class="primary" data-backup-ask '+(busy?'disabled':'')+'>Apply '+n+' change'+(n===1?'':'s')+'…</button></div>';
 }
 var r=v.result;
 if(r&&r.length)html+='<h4>Last load</h4><ul class="member-list">'+r.map(function(s){return '<li><span><strong>'+esc(s.label)+'</strong><br><span class="muted">'+esc(s.message)+'</span></span>'+chip(s.ok?'Done':'Failed',s.ok?'on':'partial')+'</li>'}).join('')+'</ul>';
 replaceControls($('quickBackup'),html,['data-backup-save','data-backup-file','data-backup-ask','data-backup-confirm','data-backup-cancel']);
}
function saveBackup(){
 if(backupView.busy)return;backupView.busy=true;backupView.error=null;backupView.note='Reading the settings…';renderBackup();
 return api('/settings-file').then(function(d){
  if(d.format!=='vetro-settings'||!d.sections)throw Error('Unexpected answer from the TV.');
  var url=URL.createObjectURL(new Blob([JSON.stringify(d,null,2)+'\\n'],{type:'application/json'})),a=document.createElement('a');
  a.href=url;a.download='vetro-settings-'+String(d.savedAt||'').slice(0,10)+'.json';document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url)},60000);
  var missing=Object.keys(d.notRead||{}),root=missing.filter(function(k){return d.notRead[k]==='needs-root'});
  backupView.note='Settings saved.'+(missing.length?' Not in the file: '+backupNames(missing)+(root.length===missing.length?' (they need Root access).':'.'):'')+' Nothing was uploaded.';
 }).catch(function(e){backupView.note='';backupView.error='Not saved: '+e.message}).finally(function(){backupView.busy=false;renderBackup()});
}
function loadBackupFile(f){
 if(backupView.busy)return;backupView.plan=null;backupView.result=null;backupView.confirm=false;backupView.note='';backupView.error=null;backupView.name=f.name||'';
 if(f.size>262144){backupView.error=f.name+' is larger than 256 KB, so it is not a Vetro settings file.';return renderBackup()}
 var rd=new FileReader();
 rd.onerror=function(){backupView.error='Could not read '+f.name+'.';renderBackup()};
 rd.onload=function(){var file;try{file=JSON.parse(String(rd.result))}catch(x){backupView.error=f.name+' is not a Vetro settings file.';return renderBackup()}
  backupView.busy=true;backupView.note='Comparing the file with this TV…';renderBackup();
  api('/settings-file/plan',{file:file}).then(function(p){if(!p||!Array.isArray(p.steps))throw Error('Unexpected answer from the TV.');backupView.plan=p;backupView.note=''})
   .catch(function(e){backupView.note='';backupView.error=e.message}).finally(function(){backupView.busy=false;renderBackup()});
 };
 rd.readAsText(f);
}
function runBackup(){
 var p=backupView.plan;if(!p||backupView.busy)return;
 if(quickBusy||winsBusy||keepBusy||uiOperationBusy.restore){say('Wait for the current action to finish.');return}
 backupView.confirm=false;backupView.busy=true;backupView.result=[];renderBackup();
 return runUiOperation('backup','Import settings file','TV',null,function(mark){
  return p.steps.reduce(function(chain,s){return chain.then(function(){
   return api(s.path,s.body).then(function(d){if(d&&d.plugin&&d.plugin.state==='failed')throw Error('It could not start: '+d.plugin.lastError);backupView.result.push({label:s.label,ok:true,message:'Done.'})},function(e){backupView.result.push({label:s.label,ok:false,message:e.message})}).then(renderBackup);
  })},Promise.resolve()).then(function(){
   var bad=backupView.result.filter(function(s){return !s.ok}).length,done=backupView.result.length-bad;
   var message=done+' change'+(done===1?'':'s')+' made'+(bad?', '+bad+' failed':'')+'.';
   mark(message,'Checked on the TV');backupView.plan=null;
   return {state:bad?'warning':'success',resultLabel:bad?'Partly loaded':'Loaded',message:message};
  });
 }).finally(function(){backupView.busy=false;renderBackup();loadQuick(true);[loadDock,loadRules,loadMqtt,loadPerf,function(){return loadTvLanguage().then(renderUi)},function(){return loadPlugins(true)}].forEach(function(f){try{Promise.resolve(f()).catch(function(){})}catch(e){}})});
}
// --- Launcher: a minimal launcher for the Home key. The service builds its app list from Samsung's Home row. ---
var dockData=null,dockError=null,dockBusy=false,dockTab='row',customConfirm=false,customChoice=null,customChosen='';
${require('./dock.js').customCandidate.toString()}
function launcherOn(d){return d.mode?d.mode!=='off':!!d.enabled}
var dockSeq=0;
function loadDock(){var mine=++dockSeq;return api('/dock').then(function(d){if(mine===dockSeq){dockData=d;launcherEnabled=launcherOn(d);dockError=null}}).catch(function(e){if(mine===dockSeq)dockError=e.message}).finally(function(){renderDock();renderQuick();renderUi()})}
function isTizenTube(id){return String(id).toLowerCase().indexOf('tizentube')>=0}
// TizenTube is a sideloaded app. It has a tile when the launcher list has it; it is installed when the TV registry or that list has it.
// "Not installed" is only said once the registry has been read.
function dockHasTizenTube(d){return (d.entries||[]).some(function(e){return isTizenTube(e.appId)})}
function tizenTubeInstalled(d){return dockHasTizenTube(d)||(inventory||[]).some(function(a){return isTizenTube(a.appId)})}
// TV-Store (A2STVStore.Store): the last list the launcher was given says whether it is there, or the TV's app list.
function tvStoreInstalled(d){return !!(d.apps&&d.apps.tvStoreInstalled)||(inventory||[]).some(function(a){return a.appId==='A2STVStore.Store'})}
function previewTile(e,size,pill,sel,sourceImages){var art=/^source:/.test(e.appId)?'&images='+(sourceImages?'1':'0'):'';return '<div class="lp-tile'+(pill?' lp-oval':'')+(sel?' lp-sel':'')+'" style="width:'+(pill?232:size)+'px;height:'+(pill?48:size)+'px;border-radius:'+(pill?'24px':'16%')+'" aria-label="'+esc(e.label)+'">'+(e.slug.indexOf('sample-')===0?esc(e.label.slice(0,2)):'<img alt="'+esc(e.label)+'" src="/dock/icon?slug='+encodeURIComponent(e.slug)+art+'" data-initials="'+esc(e.label.slice(0,2))+'">')+'</div>'}
var sampleRow=[{slug:'sample-1',label:'Netflix'},{slug:'sample-2',label:'YouTube'},{slug:'sample-3',label:'Prime Video'},{slug:'sample-4',label:'Disney+'},{slug:'sample-5',label:'Plex'},{slug:'sample-6',label:'Sport'},{slug:'sample-7',label:'Music'},{slug:'allapps',label:'All apps',system:true},{slug:'samsunghome',label:'Samsung Home',system:true}];
// The launcher over the TV picture, at 1920 x 1080 scaled to its box (fitPreview). extra: more classes (lp-rise: the bar comes up
// from the bottom, for the Overview's slideshow); id: the Launcher tab's own copy.
// The Control center's cards. An older service has only the Task manager switch: it reads as that card alone.
// A Shard's card is named "shard:<plugin id>"; its name is the label the Shard gave (cardShards, from the service).
function cardInfo(c,d){d=d||dockData||{};if(CARD_INFO[c])return CARD_INFO[c];var l=d.cardShards&&d.cardShards[c];return l?{name:l,text:'A Shard adds this card. Press OK to choose a row. If the Shard does not respond, the card says “Not available”.'}:{name:c,text:''}}
var CARD_INFO={tasks:{name:'Task manager',tv:'Running apps',text:'Apps sorted by memory. Press OK to switch, hold OK to close. By zabique.'},audio:{name:'Audio output',text:'Press OK to choose TV speakers or paired Bluetooth audio.'},picture:{name:'Picture mode',text:'Press OK to change Picture mode for this source. Locked in Game mode.'},sleep:{name:'Sleep timer',text:'Samsung’s timer: off, 30, 60, 120 or 180 minutes. The TV warns a minute before.'}};
function dockCards(d){var c=d&&Array.isArray(d.cards)?d.cards:(d&&d.taskManager?['tasks']:[]);if(c.length)keepCards(c);return c}
// The Overview has one switch for the whole Control center: off sends no cards, and on must bring back the cards that were
// chosen (in the Launcher tab), not only the Task manager. The last choice is kept here and in the browser.
var lastCards=null;
function keepCards(c){var t=c.join(',');if(lastCards===t)return;lastCards=t;try{localStorage.setItem('vetro.cards',t)}catch(e){}}
// The name the TV writes under the bar for one card: its title there (the Task manager's card reads Running apps).
function cardTitle(c,d){var i=cardInfo(c,d);return i.tv||i.name}
function rememberedCards(){var t=lastCards;if(t===null){try{t=localStorage.getItem('vetro.cards')}catch(e){}}var ch=dockData&&dockData.cardChoices||[],c=String(t||'').split(',').filter(function(x){return CARD_INFO[x]||ch.indexOf(x)>=0});return c.length?c:['tasks']}
var cardsDraft=null,cardsPick=null,cardsDrag=null,cardsTouch=null,cardsTouchSkipClick=0;
function cardsWith(d,card,on){
 var choices=d.cardChoices||['tasks','audio','picture','sleep'];
 var now=dockCards(d).filter(function(c){return choices.indexOf(c)>=0});
 if(!on)return now.filter(function(c){return c!==card});
 if(now.indexOf(card)>=0||choices.indexOf(card)<0)return now;
 return now.concat([card]);
}
function cardsReorder(list,from,to){
 var out=list.slice(),i=out.indexOf(from),j=out.indexOf(to);
 if(i<0||j<0||i===j)return out;
 out.splice(j,0,out.splice(i,1)[0]);
 return out;
}
function activeCardOrder(d){
 var saved=dockCards(d);
 if(!cardsDraft||saved.length<2)return saved;
 var kept=cardsDraft.filter(function(c){return saved.indexOf(c)>=0});
 saved.forEach(function(c){if(kept.indexOf(c)<0)kept.push(c)});
 return kept.length===saved.length?kept:saved;
}
function cardsDirty(d){
 var saved=dockCards(d),cur=activeCardOrder(d);
 return cur.length>1&&cur.join(',')!==saved.join(',');
}
function setCardDraft(next){
 var saved=dockCards(dockData||{});
 cardsDraft=next.join(',')===saved.join(',')?null:next;
 cardsPick=null;
 renderDock();
}
// The clock the launcher writes above the bar: the browser's 12- or 24-hour habit when it is turned on.
function clockDefault(){try{return /[AP]M/i.test(new Date(2020,0,1,13).toLocaleTimeString())?'12':'24'}catch(e){return '24'}}
function clockText(mode,t){var h=t.getHours(),m=('0'+t.getMinutes()).slice(-2);return mode==='12'?((h%12)||12)+':'+m+' '+(h<12?'AM':'PM'):('0'+h).slice(-2)+':'+m}
function lpMarkup(d,extra,id){
 var real=(d.entries||[]).length>0,all=real?d.entries:sampleRow,apps=all.filter(function(e){return !e.system}),sys=all.filter(function(e){return e.system});
 var row=apps.map(function(e,i){return previewTile(e,i===0&&!d.noMotion?112:92,false,i===0,d.useSourceImages)}).join('')+(sys.length?'<i class="lp-divider"></i>'+'<div class="lp-stack">'+sys.map(function(e){return previewTile(e,92,true,false,d.useSourceImages)}).join('')+'</div>':'');
 var cards=dockCards(d),tasks=cards.length>0,hint=cards.length===1?cardTitle(cards[0],d):'Control center';
 // Under the bar, a band like the dock's: the selected name at the left (Names under icons), Source and the Control center at the right.
 // With none of the three the band is not there and the bar sits lower, as on the TV.
 var first=d.nameLabels&&apps[0]?apps[0]:null,hints=(d.sourcesPage===false?'':'<span class="lp-hint">Source'+RS_UP+'</span>')+(tasks&&d.controlCenterHint!==false?'<span class="lp-hint lp-hint-below">'+esc(hint)+RS_DOWN+'</span>':'');
 var band=first||hints?'<div class="lp-band">'+(first?'<span class="lp-name">'+esc(first.label)+'</span>':'')+'<span class="lp-hints">'+hints+'</span></div>':'';
 return '<div class="lp'+(d.noMotion?' lp-reduced':'')+(first?' lp-names':'')+(tasks?' lp-tasks':'')+(extra?' '+extra:'')+'"'+(id?' id="lp"':'')+' role="img" aria-label="Preview of the launcher over a TV picture"><div class="lp-stage"><div class="lp-scene"></div><div class="lp-bug"><i></i><b>12</b><span>Evening Light HD</span></div><div class="lp-dock">'+(d.clock==='12'||d.clock==='24'?'<div class="lp-top"><span class="lp-clock">'+clockText(d.clock,new Date())+'</span></div>':'')+'<div class="lp-pill"><div class="lp-row">'+row+'</div></div>'+band+'</div></div></div>';
}
// Every launcher picture on screen (the Launcher tab's and the Overview's) is scaled to its box; one in a hidden slide waits.
var fitTimer=null;
function fitPreview(){
 var all=document.querySelectorAll?document.querySelectorAll('.lp'):[],w=[],k;
 for(k=0;k<all.length;k++)w.push(all[k].clientWidth);   // every width read before any is written: one layout, not one per picture
 for(k=0;k<all.length;k++)fitOne(all[k],w[k]);
}
function fitOne(lp,width){
 if(!lp||!lp.style||!lp.querySelectorAll)return;var cw=width===undefined?lp.clientWidth:width;if(!cw)return;
 var s=cw/1920;if(lp.vetroScale!==s){lp.vetroScale=s;lp.style.setProperty('--s',s);lp.style.height=Math.round(1080*s)+'px'}
 lp.querySelectorAll('.lp-tile img').forEach(function(img){
  function judge(){
   if(img.vetroJudged||!img.parentNode)return;img.vetroJudged=true;   // once per picture: the read-back through a canvas is not free, and this runs at every slide change
   if(img.parentNode.classList.contains('lp-oval'))return;
   try{var w=img.naturalWidth,h=img.naturalHeight,c=document.createElement('canvas');c.width=c.height=32;var x=c.getContext('2d');x.drawImage(img,0,0,32,32);
    var px=x.getImageData(0,0,32,32).data,opaque=0;for(var i=3;i<px.length;i+=4)if(px[i]>200)opaque++;
    var tile=img.parentNode;
    if(Math.abs(w-h)>2){tile.classList.add('lp-wide');tile.style.setProperty('--bg','url('+img.src+')')}
    else if(opaque/1024<0.8)tile.classList.add('lp-loose');
    if(tile.classList.contains('lp-sel')){
     var r=0,g=0,b=0,t=0;
     for(var k=0;k<px.length;k+=4){var a=px[k+3];if(!a)continue;var mx=Math.max(px[k],px[k+1],px[k+2]),mn=Math.min(px[k],px[k+1],px[k+2]),q=(a/255)*(0.15+(mx?(mx-mn)/mx:0))*(mx>40?1:0.2);r+=px[k]*q;g+=px[k+1]*q;b+=px[k+2]*q;t+=q}
     if(t>0)tile.style.setProperty('--glow','rgba('+Math.round(r/t)+','+Math.round(g/t)+','+Math.round(b/t)+',.44)');
    }
   }catch(e){}
  }
  // No picture: a pill keeps its name on one line, a square tile shows two letters (a long name would wrap and spill).
  img.onerror=function(){var tile=img.parentNode;if(!tile)return;tile.classList.add('lp-missing');tile.textContent=tile.classList.contains('lp-oval')?(img.alt||'?'):(img.dataset.initials||'?')};
  if(img.vetroJudged)return;
  if(img.complete){if(img.naturalWidth)judge();else img.onerror();}else img.onload=judge;
 });
}
// Launcher: four tabs. Row (the default) is the editor: the row drawn as on the TV, one panel for the selected tile, one Add tile
// flow and the bar's own settings. All apps, Control center and Settings (what Home opens, Sources, behaviour, troubleshooting).
function markDrafts(){
 var rowMark=$('dtab-row-draft'),cardMark=$('dtab-cards-draft');
 if(rowMark)rowMark.hidden=rowDraft===null;
 if(cardMark)cardMark.hidden=!(dockData&&cardsDirty(dockData));
}
function renderDock(){
 markDrafts();
 var d=dockData,ids=['dockRow','dockApps','dockCards','dockSettings'];
 if(!d){var wait='<div class="panel"><p class="notice">'+esc(dockError||'Reading…')+'</p></div>';ids.forEach(function(id){paint($(id),wait)});return}
 var cbox=$('dockCards');if(cbox)replaceControls(cbox,cardsMarkup(d),['data-dock-slot','data-dock-cards-apply','data-dock-cards-cancel','data-dock-card','data-dock-cards-hint']);
 renderSettings();
 renderTiles();
}
// A switch row of the launcher's pages: a title, one plain sentence, chips only for what the switch cannot say.
function optItem(id,title,text,attr,on,dis,extra){return '<div class="quick-item" data-quick-item="'+id+'"><div><h3>'+esc(title)+'</h3>'+(text?'<p>'+text+'</p>':'')+(extra?'<div class="quick-state">'+extra+'</div>':'')+'</div>'+switchMarkup(attr,on,dis,title)+'</div>'}
// The Launcher tab's Control center: its picture beside one switch per card.
function cardsMarkup(d){
 var navUsed=uiRules?uiConflicts(uiRules,UI_TASK_KEYS):[];
 var cards=dockCards(d),maxCards=d.maxCards||4,visibleCards=d.visibleCards||3,order=activeCardOrder(d),dirty=cardsDirty(d);
 var taskState=(cards.length?chip(cards.length+' of '+maxCards+' cards','on'):chip('Off'))+(dirty?chip('Order changed'):'')+(cards.length&&d.mode==='custom'?chip('Only in the Vetro launcher','partial'):cards.length&&d.mode==='off'?chip('Needs the Vetro launcher','partial'):'');
 var taskNote=navUsed.length?'<p class="quick-callout">'+(navUsed.length===1?'A shortcut of yours uses ':'Shortcuts of yours use ')+navUsed.map(function(x){return 'Key '+esc(x.label)+' ('+esc(x.code)+') opens '+esc(ruleName(x.rule))}).join('; ')+'. While the remote interception is on, the launcher never gets that key, so the Control center cannot use it.</p>':'';
 var orderBar=order.length>1?'<p class="notice" id="cardOrderLabel">Card order — drag to reorder, or hold and drag on touch.</p><div class="card-order" role="group" aria-labelledby="cardOrderLabel">'+order.map(function(c,i){var info=cardInfo(c,d);return '<button type="button" class="card-slot" draggable="true" data-dock-slot="'+esc(c)+'" aria-pressed="'+(cardsPick===c?'true':'false')+'" aria-label="'+esc(info.name)+', position '+(i+1)+' of '+order.length+'" title="Drag to reorder, or hold and drag on touch"'+(dockBusy||!d.installed?' disabled':'')+'><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="6" cy="4" r="1.1" fill="currentColor"/><circle cx="10" cy="4" r="1.1" fill="currentColor"/><circle cx="6" cy="8" r="1.1" fill="currentColor"/><circle cx="10" cy="8" r="1.1" fill="currentColor"/><circle cx="6" cy="12" r="1.1" fill="currentColor"/><circle cx="10" cy="12" r="1.1" fill="currentColor"/></svg><b>'+(i+1)+'</b><span>'+esc(info.name)+'</span></button>'}).join('')+'</div>'+(dirty?'<p class="section-note">Unsaved card order. Card switches apply immediately.</p><div class="quick-actions"><button type="button" class="primary" data-dock-cards-apply'+(dockBusy||!d.installed?' disabled':'')+'>Apply order</button><button type="button" data-dock-cards-cancel'+(dockBusy?' disabled':'')+'>Cancel</button></div>':''):'';
 var head='<div class="quick-item" data-quick-item="control-center"><div><h3>Control center</h3><p>Down on the apps row opens up to '+maxCards+' cards, '+visibleCards+' at a time; Left and Right move between them.'+(d.cardShards&&Object.keys(d.cardShards).length?' A Shard card keeps its Shard on, which uses some of the TV’s memory.':'')+'</p><div class="quick-state">'+taskState+'</div>'+taskNote+orderBar+'</div></div>';
 var list=(d.cardChoices||['tasks','audio','picture','sleep']).map(function(c){var info=cardInfo(c,d),on=cards.indexOf(c)>=0;
  return '<div class="quick-item" data-quick-item="card-'+esc(c)+'"><div><h3>'+esc(info.name)+'</h3><p>'+info.text+'</p></div>'+switchMarkup('data-dock-card="'+esc(c)+'"',on,dockBusy||!d.installed||(!on&&cards.length>=maxCards),info.name)+'</div>'}).join('');
 list+=(Array.isArray(d.cardsPaused)?d.cardsPaused:[]).map(function(x){return '<div class="quick-item" data-quick-item="card-paused-'+esc(x.card)+'"><div><h3>'+esc(x.label)+'</h3><p>'+esc(x.why)+'. Your choice is kept: the card comes back with the Shard.</p><div class="quick-state">'+chip('Paused','partial')+'</div></div></div>'}).join('');
 list+=optItem('cards-hint','“Control center” under the bar','Down opens the cards either way.','data-dock-cards-hint',d.controlCenterHint!==false,dockBusy||!d.installed,cards.length?'':chip('No card is on'));
 var shot='<div class="dock-left panel"><h3>Preview</h3><div class="tuner-shots"><figure class="tuner-shot">'+osdTasksPreview()+'<figcaption><strong>Control center</strong><span class="tuner-opens">'+remoteKey('pad-down','Down')+' '+remoteKey('pad-ok','OK')+'</span><span>'+(cards.length?'Left and Right move between the cards.':'Shows once a card is on.')+'</span></figcaption></figure></div></div>';
 return '<div class="dock-layout">'+shot+'<div class="quick-group">'+head+list+'</div></div>';
}
var DOCK_TABS=['row','apps','cards','settings'],DOCK_PANELS={row:'dockRow',apps:'dockApps',cards:'dockCards',settings:'dockSettings'};
function showDockTab(id){
 id={vetro:'settings',custom:'settings',look:'row',tiles:'row'}[id]||id;   // the names of 0.7.5's tabs, for links that still use them
 dockTab=DOCK_TABS.indexOf(id)>=0?id:'row';
 document.querySelectorAll('[data-dock-tab]').forEach(function(b){if(b.getAttribute('role')!=='tab')return;var on=b.dataset.dockTab===dockTab;b.setAttribute('aria-selected',on);b.tabIndex=on?0:-1});
 DOCK_TABS.forEach(function(t){var p=$(DOCK_PANELS[t]);if(p)p.hidden=t!==dockTab});
 revealTab($('dtab-'+dockTab));
 if(dockTab==='apps'&&dockData)renderApps(dockData);
}
function customName(id){var a=(inventory||[]).filter(function(x){return x.appId===id})[0];return a&&a.name?a.name:id}
// Launcher > Settings. What Home opens is one choice of three; picking another shows what it does and asks before it changes.
var homePick=null;
// The custom launcher's app may use Vetro's API only when the owner says so: it then has Vetro's rights, root included.
function customApiItem(d,dis){var name=esc(customName(d.customApp));return optItem('custom-api','Let '+customName(d.customApp)+' control Vetro',name+' can change any Vetro setting and run commands as root on the TV. Turn this on only for an app you trust.','data-custom-api',!!d.customApi,dis,d.customApi&&!d.customApiActive?chip('Not applied on the TV yet','partial'):!d.customApi&&d.customApiActive?chip('Still allowed on the TV; Vetro takes it back at the next check','partial'):'')}
function homeMode(d){var m=uiLauncherMode(d);return m==='vetro'||m==='custom'?m:'samsung'}
function renderSettings(){
 var box=$('dockSettings'),d=dockData;if(!box||!d)return;
 var dis=dockBusy||!d.installed,cur=homeMode(d),pick=homePick&&homePick!==cur?homePick:cur;
 var rows=(inventory||[]).filter(customCandidate).sort(function(a,b){return String(a.name||a.appId).localeCompare(String(b.name||b.appId))});
 if(d.customApp&&!rows.some(function(r){return r.appId===d.customApp}))rows.unshift({appId:d.customApp,name:d.customApp});
 var chosen=customChoice&&rows.some(function(r){return r.appId===customChoice})?customChoice:d.customApp||(rows[0]&&rows[0].appId)||'';
 customChosen=chosen;
 var now=cur==='vetro'?'the Vetro launcher':cur==='custom'?esc(customName(d.customApp)):'Samsung Home';
 var state=!d.installed?chip('Not in this package','partial'):cur==='samsung'?'':d.running===true?chip('Running','on'):d.running===false?chip('Not running','partial'):chip('State unknown','partial');
 var seg='<div class="segmented home-choice" role="group" aria-label="What Home opens">'+[['samsung','Samsung Home'],['vetro','Vetro launcher'],['custom','Another app']].map(function(c){return '<button type="button" data-home-choice="'+c[0]+'" aria-pressed="'+(pick===c[0])+'"'+(dis?' disabled':'')+'>'+c[1]+'</button>'}).join('')+'</div>';
 var picker=!inventory.length?'<p class="section-note">Reading the app list…</p>':!rows.length?'<p class="section-note">No installed launcher app found. Install one on the TV, then refresh.</p>':'<label class="field"><span>App for the Home key</span><select data-custom-app'+(dis?' disabled':'')+'>'+rows.map(function(r){return '<option value="'+esc(r.appId)+'"'+(r.appId===chosen?' selected':'')+'>'+esc(appLabel(r))+'</option>'}).join('')+'</select></label>';
 var detail='';
 if(pick===cur){
  detail=cur==='vetro'?'<p>The Vetro launcher, with the same apps and icons as Samsung Home. Change its row in the Row tab.</p>'
   :cur==='custom'?picker+(chosen&&chosen!==d.customApp?'<div class="quick-actions"><button data-custom-change'+(dis?' disabled':'')+'>Use '+esc(customName(chosen))+'</button></div>':'')+'<p class="section-note">Samsung Home stays installed and enabled.</p>'+customApiItem(d,dis)
   :'<p>Samsung’s own Home.</p>';
 }else if(pick==='vetro'){
  detail=cur==='custom'?launcherSwitchConfirmMarkup('vetro'):'<div class="inline-confirm" role="group" aria-label="Confirm launcher"><p><strong>Turn on the Vetro launcher?</strong> The Home key opens it instead of Samsung’s Home, and Vetro closes Samsung’s Home each time you press it. If the launcher stops, the Home key goes back to Samsung’s Home by itself. Samsung’s <em>Autorun Smart Hub</em> is off while the launcher is on, so the TV does not power on into Samsung’s Home.</p>'+launcherConflictNote('vetro')+'<div class="row"><button data-dock-cancel>Cancel</button><button class="primary" data-dock-confirm>Turn on launcher</button></div></div>';
 }else if(pick==='custom'){
  detail=picker+(launcherSwitchAsk==='custom'?launcherSwitchConfirmMarkup('custom'):customConfirm&&chosen?'<div class="inline-confirm" role="group" aria-label="Confirm custom launcher"><p><strong>Use '+esc(customName(chosen))+' as the launcher?</strong> Home opens this app, closes Samsung Home and turns off Autorun Smart Hub. If the app keeps failing to start, Home returns to Samsung Home.</p>'+launcherConflictNote('custom')+'<div class="row"><button data-custom-cancel>Cancel</button><button class="primary" data-custom-confirm>Turn on</button></div></div>':chosen?'<div class="quick-actions"><button class="primary" data-home-custom-go'+(dis?' disabled':'')+'>Use '+esc(customName(chosen))+'</button><button data-home-cancel>Cancel</button></div>':'');
 }else{
  detail='<div class="inline-confirm" role="group" aria-label="Confirm Samsung Home"><p><strong>Go back to Samsung Home?</strong> Home opens Samsung’s Home again. Your row, tiles and settings are kept for later.</p><div class="row"><button data-home-cancel>Cancel</button><button class="primary" data-home-samsung>Use Samsung Home</button></div></div>';
 }
 var problem=d.error?'<p class="quick-callout">'+esc(d.error)+'</p>':d.probeError?'<p class="quick-callout">The launcher state could not be read: '+esc(d.probeError)+'</p>':'';
 if(cur!=='custom'&&d.customApiActive)problem+='<p class="quick-callout">An earlier launcher app can still control Vetro. Vetro takes this back at its next check, once root is connected.</p>';
 var home='<section class="quick-group" aria-labelledby="setHomeTitle"><h2 class="section-title" id="setHomeTitle">${sectionIcon('home')}Home button</h2><div class="quick-item" data-quick-item="launcher"><div><p>Home opens '+now+'.</p>'+(state?'<div class="quick-state">'+state+'</div>':'')+seg+detail+problem+'</div></div></section>';
 var sources='<section class="quick-group" aria-labelledby="setSourcesTitle"><h2 class="section-title" id="setSourcesTitle">${sectionIcon('tv')}Sources</h2>'+
  optItem('sources-page','Sources page','Up on the row opens the TV’s inputs. Inputs on the row stay there when it is off.','data-dock-sources-page',d.sourcesPage!==false,dis)+
  optItem('useSourceImages','Samsung’s pictures for HDMI tiles','On the row and the Sources page.','data-dock-source-option="useSourceImages"',!!d.useSourceImages,dis)+
  optItem('connectedSourcesOnly','Only connected inputs','Sources lists TV and the HDMI ports with a device plugged in and on.','data-dock-source-option="connectedSourcesOnly"',!!d.connectedSourcesOnly,dis)+
  optItem('hideTvSource','Hide TV','For a TV without an antenna. The tuner and remapped keys still use it; with no other input, TV stays.','data-dock-source-option="hideTvSource"',!!d.hideTvSource,dis)+'</section>';
 var idleOn=d.closeIdleHome!==false,noTube=inventory.length>0&&!tizenTubeInstalled(d);
 var behaviour='<section class="quick-group" aria-labelledby="setBehaviourTitle"><h2 class="section-title" id="setBehaviourTitle">${sectionIcon('sliders')}Vetro launcher</h2>'+
  optItem('show-on-wake','Open at wake','The launcher opens when the TV wakes from standby, over Live TV or the input you were on. A device that switches the TV to another input keeps it.','data-dock-wake',d.showOnWake!==false,dis)+
  optItem('close-idle-home','Close idle Samsung Home','Samsung Home closes 25 s after the TV wakes from standby, or after 10 minutes unused. It opens again when you choose it, a little slower the first time.','data-dock-idle-home',idleOn,dis,(d.idleHomeClears?chip('Closed '+d.idleHomeClears+(d.idleHomeClears===1?' time':' times')+' since Vetro started'):'')+(idleOn&&d.idleHomeStopped?chip('Paused: the TV opens it again by itself; turn this off and on to try again','partial'):''))+
  (noTube&&!d.fixTizenTube?'<div class="quick-item" data-quick-item="fix-tizentube"><div><h3>Fix TizenTube</h3><p>Uses YouTube’s icon for TizenTube and closes Samsung’s YouTube first.</p><div class="quick-state">'+chip('TizenTube is not installed on this TV','partial')+'</div></div></div>'
    :optItem('fix-tizentube','Fix TizenTube','Uses YouTube’s icon for TizenTube and closes Samsung’s YouTube first.','data-dock-fix',!!d.fixTizenTube,dis,noTube?chip('TizenTube is not installed on this TV','partial'):d.enabled&&!dockHasTizenTube(d)?chip('TizenTube is not in Samsung’s Home row','partial'):''))+'</section>';
 var apps=d.apps?'<p class="notice">'+d.apps.count+' app'+(d.apps.count===1?'':'s')+' from Samsung’s Home row.'+(d.apps.skipped&&d.apps.skipped.length?' Left out: '+d.apps.skipped.map(function(x){return esc(x.item.split('@').pop())+' ('+esc(x.reason.toLowerCase())+')'}).join(', ')+'.':'')+'</p>':'';
 var log=d.log?'<details><summary>Launcher log</summary><pre class="small-mono">'+esc(d.log)+'</pre></details>':'';
 var trouble='<section class="quick-group" aria-labelledby="setTroubleTitle"><h2 class="section-title" id="setTroubleTitle">${sectionIcon('tools')}Troubleshooting</h2><div class="quick-item" data-quick-item="launcher-tools"><div><p>Refresh status reads the launcher’s state again.'+(d.enabled?' Rebuild app list reads Samsung’s Home row again and restarts the launcher.':'')+'</p>'+apps+'<div class="quick-actions"><button data-dock-reload>Refresh status</button>'+(d.enabled?'<button data-dock-rebuild'+(dis?' disabled':'')+'>Rebuild app list</button>':'')+'</div>'+log+'</div></div></section>';
 var samsung='<section class="quick-group" aria-labelledby="customHomeTitle"><h2 class="section-title" id="customHomeTitle">${sectionIcon('disable')}Samsung Home</h2><p class="section-note">To change launchers, use Home button above. Leave Samsung Home enabled.</p>'+quickGroups.filter(function(g){return g.section==='home'}).map(function(g){return groupItem(g)}).join('')+'</section>';
 replaceControls(box,'<div class="stack"><p class="ui-lead">Choose what Home opens and which inputs appear in the launcher.</p>'+home+sources+behaviour+'<div class="zone-split"><p><strong>Troubleshooting and advanced settings</strong></p></div>'+trouble+samsung+'</div>',['data-home-choice','data-dock-confirm','data-custom-confirm','data-launcher-switch-confirm','data-home-samsung','data-home-custom-go','data-custom-app','data-dock-sources-page','data-dock-source-option','data-dock-wake','data-dock-idle-home','data-dock-fix','data-dock-reload','data-dock-rebuild']);
}
// Launcher > Row: custom tiles of the user's own (dock.js saveTile), names and pictures, and the row's order, all from one panel.
var tileEdit=null,tileAsk=null,tileBusy=false,tileNote=null,tileIconRev=0,lookEdit=null;
// The row being changed, as row keys, until Save; null shows the launcher's own row. rowSel: the selected tile; rowAdd: the Add
// tile panel's page (apps, inputs, tiles) while it is open.
var rowDraft=null,MAX_ROW_TILES=40,rowSel,rowAdd=null,appsFilter='all',appsQuery='',addQuery='';
// A list's search: an item stays when its name has the words typed (lowercase), the list is not drawn again.
function listHit(name,q){return !q||String(name).toLowerCase().indexOf(q)>=0}
function rowSaved(d){return (Array.isArray(d&&d.entries)?d.entries:[]).filter(function(e){return e.key}).map(function(e){return e.key})}
function rowNow(d){return rowDraft||rowSaved(d)}
// Every tile the page knows by key: custom tiles, the All apps page's, the hidden ones, the inputs and the row's, for names and icons.
function rowTileInfo(d){var m={};(Array.isArray(d&&d.tiles)?d.tiles:[]).forEach(function(t){m['tile:'+t.id]={key:'tile:'+t.id,label:t.label,slug:''}});[d&&d.inputs,d&&d.allAppsHidden,d&&d.allApps,d&&d.entries].forEach(function(l){(Array.isArray(l)?l:[]).forEach(function(e){if(e&&e.key)m[e.key]=e})});return m}
function rowIcon(e){var look=lookOf(e.key),name=look.name||e.label||'?';return '<img class="tile-pic" alt="" data-letter="'+esc(name.charAt(0).toUpperCase())+'" src="'+esc(look.picture?pictureUrl(e.key):'/dock/icon?slug='+encodeURIComponent(e.slug||'')+'&v='+tileIconRev)+'">'}
function rowName(k,info){var e=info[k]||{};return lookOf(k).name||e.label||k}
function rowKind(k){return /^tile:/.test(k)?'Custom tile':/^source:/.test(k)?'Input':/^live:/.test(k)?'Live TV':'App'}
// The row as the TV draws it: the clock above, the tiles and the pinned pills, the selected name and the hints under the bar.
// Scaled from the dock (a 92 px icon is 64 here): slate bar with its rim, 16 % corners, the ice ring, outlined pills, chevrons drawn.
var RS_UP='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',RS_DOWN='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
 RS_GRID='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/></svg>',
 RS_BACK='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
function rowStripMarkup(d,keys,info,lock){
 var sys=(Array.isArray(d.entries)?d.entries:[]).filter(function(e){return e.system}).map(function(e){return e.label});if(!sys.length)sys=['All apps','Samsung Home'];
 var tiles=keys.map(function(k,i){var name=rowName(k,info),e=info[k]||{key:k,label:k,slug:''};return '<li><button type="button" class="rs-tile'+(k===rowSel?' is-sel':'')+(lock?'':' rs-drag')+'" draggable="false" data-row-select="'+esc(k)+'" aria-pressed="'+(k===rowSel)+'" aria-label="'+esc(name)+', '+(i+1)+' of '+keys.length+'" title="'+esc(name)+'">'+rowIcon(e)+'</button></li>'}).join('');
 var cards=dockCards(d),hints=(d.sourcesPage===false?'':'<span>Source'+RS_UP+'</span>')+(cards.length&&d.controlCenterHint!==false?'<span>'+esc(cards.length===1?cardTitle(cards[0],d):'Control center')+RS_DOWN+'</span>':'');
 var clock=d.clock==='12'||d.clock==='24'?clockText(d.clock,new Date()):'';
 return '<div class="rs"><div class="rs-top" aria-hidden="true">'+esc(clock)+'</div><div class="rs-bar"><ol class="rs-row" aria-label="The launcher’s row">'+tiles+'</ol><span class="rs-sep" aria-hidden="true"></span><span class="rs-pills" aria-hidden="true">'+sys.map(function(s){return '<span>'+(s==='All apps'?RS_GRID:s==='Samsung Home'?RS_BACK:'')+esc(s)+'</span>'}).join('')+'</span></div><div class="rs-band" aria-hidden="true"><span>'+(d.nameLabels&&rowSel&&keys.indexOf(rowSel)>=0?esc(rowName(rowSel,info)):'')+'</span><span class="rs-hints">'+hints+'</span></div></div>';
}
function rowTools(keys,info,dis,lock){
 var index=keys.indexOf(rowSel),name=esc(rowName(rowSel,info));
 var add='<button data-row-add-open aria-expanded="'+!!rowAdd+'"'+(keys.length>=MAX_ROW_TILES?' disabled':lock)+'>Add tile</button>';
 var move=index<0||keys.length<2||rowAdd||tileEdit?'':'<div class="row-position"><button data-row-step="-1" aria-label="Move '+name+' left"'+(index===0?' disabled':lock)+'>←</button><span>'+(index+1)+' of '+keys.length+'</span><button data-row-step="1" aria-label="Move '+name+' right"'+(index===keys.length-1?' disabled':lock)+'>→</button></div>';
 var hint=!keys.length?'No tiles yet.':move&&!lock?'Drag a tile, or hold then drag on a phone.':'';
 var save=rowDraft?'<button class="primary" data-row-save'+lock+'>Save row</button><button data-row-cancel'+dis+'>Cancel</button>':'';
 var note=tileNote||(save?'':hint);
 return '<div class="row-tools">'+add+move+'</div><div class="row-feedback">'+(note?'<p class="section-note" role="status">'+esc(note)+'</p>':'')+(save?'<p class="section-note">Unsaved changes to this row. Switches apply immediately.</p>':'')+save+'</div>';
}
// Everything about the selected tile: name, picture (upload or the icon library), place in the row, and for a custom tile its actions.
function tilePanelMarkup(d,keys,info,dis,lock){
 var k=rowSel,i=keys.indexOf(k),e=info[k]||{key:k,label:k,slug:''},look=lookOf(k),name=rowName(k,info),isTile=/^tile:/.test(k);
 var t=isTile?(d.tiles||[]).filter(function(x){return 'tile:'+x.id===k})[0]:null;
 var head='<div class="tp-head"><div><h3 id="tilePanelTitle">'+esc(name)+'</h3><p class="section-note">'+rowKind(k)+(look.name&&!isTile?' · originally '+esc(e.label):'')+(t?' · '+t.actions.map(function(a){return esc(tileActionText(a))}).join(' · '):'')+'</p></div><button data-row-select-close aria-label="Close the panel">Close</button></div>';
 var nameRow=isTile?(t?'<h4>When it is pressed</h4><div class="quick-actions"><button data-tile-edit="'+esc(t.id)+'"'+dis+'>Edit name and actions</button></div>':'')
  :'<h4>Name</h4><div class="row tp-field"><input data-look-name aria-label="Name for '+esc(name)+'" maxlength="40" value="'+esc(lookEdit&&lookEdit.key===k?lookEdit.value:name)+'"><button data-look-name-save="'+esc(k)+'"'+dis+'>Save name</button>'+(look.name?'<button data-look-name-reset="'+esc(k)+'"'+dis+'>Use the original name</button>':'')+'</div>';
 var pic='<h4>Picture</h4><div class="quick-actions"><label class="file-pick file-button"><input type="file" accept="image/png" data-picture="'+esc(k)+'"'+dis+'><span>Upload a PNG</span></label>'+(look.picture?'<button data-picture-remove="'+esc(k)+'"'+dis+'>'+(isTile?'Remove picture':'Use the original picture')+'</button>':'')+(iconLibUrl()&&iconLibFor!==k?'<button data-look-library="'+esc(k)+'"'+dis+'>Choose from the icon library</button>':'')+'</div><p class="section-note">A square PNG, 32 to 1024 px (256 px or more stays sharp on the TV), up to 512 KB.</p>'+iconLibMarkup(k,name,dis,e.label);
 var remove=i<0?'':'<button data-row-out'+(keys.length<2?' disabled':lock)+'>Remove from row</button>';
 var erase=t?'<button class="danger" data-tile-delete="'+esc(t.id)+'"'+dis+'>Delete custom tile</button>'+(tileAsk===t.id?tileDeleteAsk(t):''):'';
 var foot=i<0?'':'<p class="section-note">'+(isTile?'Removing this tile keeps it in Add tile → Custom tiles.':rowKind(k)==='App'?'Removing the tile leaves the app installed and does not change its visibility in All apps.':'Only the shortcut is removed from the row.')+'</p>';
 return '<section class="panel tp" aria-labelledby="tilePanelTitle">'+head+nameRow+pic+'<div class="tp-foot">'+remove+erase+'</div>'+foot+'</section>';
}
// Add tile: apps (All apps, hidden ones too), the TV's inputs, and custom tiles, saved or new; each goes at the end of the row.
function addPanelMarkup(d,keys,info,dis,lock){
 var full=keys.length>=MAX_ROW_TILES;
 var item=function(e){var inRow=keys.indexOf(e.key)>=0,name=rowName(e.key,info);return '<div class="ap-item" data-name="'+esc(name.toLowerCase())+'"'+(rowAdd==='apps'&&!listHit(name,addQuery)?' hidden':'')+'>'+rowIcon(e)+'<span class="ap-name">'+esc(name)+(inRow?'<small>On the row</small>':'')+'</span>'+(inRow?'':'<button data-row-add="'+esc(e.key)+'" aria-label="Add '+esc(name)+'"'+(full?' disabled':lock)+'>Add</button>')+'</div>'};
 var byName=function(a,b){return rowName(a.key,info).toLowerCase()<rowName(b.key,info).toLowerCase()?-1:1};
 var body;
 if(rowAdd==='inputs'){var ins=(Array.isArray(d.inputs)?d.inputs:[]).filter(function(e){return e.key});body=ins.length?'<div class="ap-list">'+ins.map(item).join('')+'</div>':'<p class="section-note">The TV’s inputs are listed here once the Vetro launcher has run.</p>'}
 else if(rowAdd==='tiles'){var max=d.maxTiles||20,tl=(Array.isArray(d.tiles)?d.tiles:[]).map(function(t){return info['tile:'+t.id]});
  // A custom tile can be edited or deleted here too, also when it is not on the row.
  var tileItem=function(t){var k='tile:'+t.id,inRow=keys.indexOf(k)>=0,e=info[k];return '<div class="ap-item" data-name="'+esc(t.label.toLowerCase())+'">'+rowIcon(e)+'<span class="ap-name">'+esc(t.label)+'<small>'+(inRow?'On the row · ':'')+t.actions.map(function(a){return esc(tileActionText(a))}).join(' · ')+'</small></span><span class="quick-actions">'+(inRow?'':'<button data-row-add="'+esc(k)+'" aria-label="Add '+esc(t.label)+'"'+(full?' disabled':lock)+'>Add</button>')+'<button data-tile-edit="'+esc(t.id)+'" aria-label="Edit '+esc(t.label)+'"'+dis+'>Edit</button><button data-tile-delete="'+esc(t.id)+'" aria-label="Delete '+esc(t.label)+'"'+dis+'>Delete</button></span></div>'+(tileAsk===t.id?tileDeleteAsk(t):'')};
  var tl2=Array.isArray(d.tiles)?d.tiles:[];
  body='<p class="section-note">A custom tile runs up to '+(d.maxTileActions||5)+' actions: switch to an HDMI input, open an app, send an MQTT message to Home Assistant.</p><div class="quick-actions"><button data-tile-new'+(dis||tl.length>=max?' disabled':'')+'>New custom tile</button></div>'+(tl2.length?'<div class="ap-list">'+tl2.map(tileItem).join('')+'</div>':'')}
 else{var list=(Array.isArray(d.allApps)?d.allApps:[]).concat(Array.isArray(d.allAppsHidden)?d.allAppsHidden:[]).filter(function(e){return e.key&&!/^tile:/.test(e.key)&&!e.system}).sort(byName);   // a system launch (Samsung's store beside TV-Store) has no place on the row
  body='<input type="search" class="ap-search" data-filter-list="add" value="'+esc(addQuery)+'" placeholder="Search apps" aria-label="Search apps">'+(list.length?'<div class="ap-list">'+list.map(item).join('')+'</div>':'<p class="section-note">The TV’s apps are listed here once the Vetro launcher has run.</p>')}
 var seg='<div class="segmented" role="group" aria-label="What to add">'+[['apps','Apps'],['inputs','Inputs'],['tiles','Custom tiles']].map(function(s){return '<button type="button" data-row-add-kind="'+s[0]+'" aria-pressed="'+(rowAdd===s[0])+'">'+s[1]+'</button>'}).join('')+'</div>';
 return '<section class="panel tp" aria-labelledby="addTileTitle"><div class="tp-head"><div><h3 id="addTileTitle">Add tile</h3><p class="section-note">New tiles go at the end of the row.</p></div><button data-row-add-close>Close</button></div>'+seg+body+'</section>';
}
function tileDeleteAsk(t){return '<div class="inline-confirm" role="group" aria-label="Confirm delete"><p><strong>Delete '+esc(t.label)+'?</strong> The tile leaves the launcher and its picture is deleted.</p><div class="row"><button data-tile-cancel>Cancel</button><button class="primary" data-tile-delete-confirm="'+esc(t.id)+'">Delete tile</button></div></div>'}
function tileEditorMarkup(d,dis){
 var maxA=d.maxTileActions||5;
 return '<section class="panel tp tile-editor" aria-labelledby="tileEditTitle"><h3 id="tileEditTitle">'+(tileEdit.id?'Edit '+esc(tileEdit.label||'tile'):'New custom tile')+'</h3>'+
  '<label class="field"><span>Name</span><input data-tile-name maxlength="40" value="'+esc(tileEdit.label||'')+'" placeholder="For example Plex"></label>'+
  '<h4>When the tile is pressed</h4><p class="section-note">The actions run in order. An MQTT message needs the Home Assistant connection.</p>'+
  tileEdit.actions.map(function(a,i){return tileActionRow(a,i,tileEdit.actions.length)}).join('')+
  '<div class="quick-actions">'+(tileEdit.actions.length<maxA?'<button type="button" data-tile-action-add>Add an action</button>':'')+'</div>'+
  '<div class="row"><button data-tile-edit-cancel>Cancel</button><button class="primary" data-tile-save'+dis+'>Save tile</button></div>'+
  (tileEdit.id?'':'<p class="section-note">The tile joins the end of the row. Add a picture once it is saved.</p>')+'</section>';
}
function renderRow(d){
 var box=$('dockRow');if(!box)return;
 var on=homeMode(d)==='vetro',dis=tileBusy||dockBusy?' disabled':'',lock=dis||!on?' disabled':'',keys=rowNow(d),info=rowTileInfo(d);
 if(rowSel!==null&&keys.indexOf(rowSel)<0)rowSel=keys[0];
 if(lookEdit&&lookEdit.key!==rowSel)lookEdit=null;
 var now=on?'the Vetro launcher':homeMode(d)==='custom'?esc(customName(d.customApp)):'Samsung Home';
 var status='<div class="panel row-status"><p>Home opens '+now+'.'+(on?(d.running===false?' '+chip('Not running','partial'):''):' <span class="row-status-note">The row shows on the TV once Home opens the Vetro launcher.</span>')+'</p><button data-dock-tab="settings">Change Home</button></div>';
 var editor='<section class="panel row-editor" aria-label="Row">'+rowStripMarkup(d,keys,info,lock)+rowTools(keys,info,dis,lock)+'</section>';
 var side=tileEdit?tileEditorMarkup(d,dis):rowAdd?addPanelMarkup(d,keys,info,dis,lock):rowSel?tilePanelMarkup(d,keys,info,dis,lock):'';
 var clockMode=d.clock==='12'||d.clock==='24'?d.clock:'off',clockOn=clockMode!=='off',bdis=dockBusy||!d.installed;
 var bar='<section class="quick-group" aria-labelledby="rowBarTitle"><h2 class="section-title" id="rowBarTitle">${sectionIcon('bar')}The bar</h2><p class="section-note">Each switch applies at once.</p>'+
  optItem('clock','Clock','Above the bar, at the right.','data-dock-clock-on',clockOn,bdis,clockOn?'<div class="segmented clock-format" role="group" aria-label="Clock format"><button type="button" data-dock-clock="24" aria-pressed="'+(clockMode==='24')+'"'+(bdis?' disabled':'')+'>24-hour</button><button type="button" data-dock-clock="12" aria-pressed="'+(clockMode==='12')+'"'+(bdis?' disabled':'')+'>12-hour</button></div>':'')+
  optItem('name-labels','Name of the selected tile','Under the bar, at the left.','data-dock-names',!!d.nameLabels,bdis)+
  optItem('reduce-motion','Reduce motion','Turns off the launcher’s animations.','data-dock-still',!!d.noMotion,bdis)+
  (d.rowCustomised?'<div class="quick-item" data-quick-item="app-row"><div><h3>Samsung’s order</h3><p>Puts the row back as on Samsung Home. Your names, pictures and custom tiles stay.</p><div class="quick-actions"><button data-dock-reset-row'+(dockBusy?' disabled':'')+'>Use Samsung’s row again</button></div></div></div>':'')+'</section>';
 var strip=box.querySelector&&box.querySelector('.rs-bar'),scroll=strip&&strip.scrollLeft;
 var changed=replaceControls(box,'<div class="stack">'+status+editor+'<div class="row-cols'+(side?'':' row-cols-one')+'">'+side+'<div class="stack">'+bar+(iconLibUrl()?packPanelMarkup(d,dis):'')+'</div></div></div>',['data-row-select','data-row-add-open','data-row-add-kind','data-row-add','data-row-step','data-row-save','data-row-cancel','data-row-select-close','data-row-add-close','data-look-library','data-library-pick','data-library-pack','data-pack-choice','data-pack-find','data-pack-item','data-pack-apply','data-pack-cancel','data-pack-check','data-pack-update','data-pack-reset','data-tile-edit','data-dock-clock-on','data-dock-clock','data-dock-names','data-dock-still']);
 if(changed)bindTileIcons(box);
 var nextStrip=box.querySelector&&box.querySelector('.rs-bar');
 if(nextStrip&&nextStrip!==strip){
  if(scroll)nextStrip.scrollLeft=scroll;
  var selected=nextStrip.querySelector('.is-sel');
  if(selected){
   var bounds=nextStrip.getBoundingClientRect(),tile=selected.getBoundingClientRect();
   if(tile.left<bounds.left+8)nextStrip.scrollLeft+=tile.left-bounds.left-8;
   else if(tile.right>bounds.right-8)nextStrip.scrollLeft+=tile.right-bounds.right+8;
  }
 }
 if(tileEdit&&box.querySelector)tileEdit.actions.forEach(function(a,i){
  var k=box.querySelector('[data-tile-key="'+i+'"]');if(k)k.value=a.key||'';
  var p=box.querySelector('[data-tile-app="'+i+'"]');if(p)p.value=a.appId||'';
 });
}
// Launcher > All apps: what the TV's All apps page lists. A switch per app shows or hides it there; the store button's choice too.
function renderApps(d){
 var box=$('dockApps');if(!box)return;
 var shown=(Array.isArray(d.allApps)?d.allApps:[]).filter(function(e){return e.key}),hidden=(Array.isArray(d.allAppsHidden)?d.allAppsHidden:[]).filter(function(e){return e.key});
 var keys=rowNow(d),lock=dockBusy||!d.installed,all=shown.map(function(e){return {e:e,hidden:false}}).concat(hidden.map(function(e){return {e:e,hidden:true}}));
 all.sort(function(a,b){return String(lookOf(a.e.key).name||a.e.label).toLowerCase()<String(lookOf(b.e.key).name||b.e.label).toLowerCase()?-1:1});
 if(appsFilter==='hidden')all=all.filter(function(x){return x.hidden});
 var list=all.map(function(x){var e=x.e,name=lookOf(e.key).name||e.label,inRow=keys.indexOf(e.key)>=0;
  return '<div class="ap-item" data-name="'+esc(String(name).toLowerCase())+'"'+(listHit(name,appsQuery)?'':' hidden')+'>'+rowIcon(e)+'<span class="ap-name">'+esc(name)+(inRow?'<small>On the row</small>':'')+'</span>'+switchMarkup('data-app-visible="'+esc(e.key)+'"',!x.hidden,lock,'Show '+name+' in All apps',['Shown','Hidden'])+'</div>'}).join('');
 var seg='<div class="segmented" role="group" aria-label="Which apps"><button type="button" data-apps-filter="all" aria-pressed="'+(appsFilter!=='hidden')+'">All</button><button type="button" data-apps-filter="hidden" aria-pressed="'+(appsFilter==='hidden')+'"'+(hidden.length||appsFilter==='hidden'?'':' disabled')+'>Hidden ('+hidden.length+')</button></div>';
 var body=shown.length||hidden.length?'<div class="row ap-tools"><input type="search" class="ap-search" data-filter-list="apps" value="'+esc(appsQuery)+'" placeholder="Search" aria-label="Search apps">'+seg+'</div>'+(list?'<div class="ap-list">'+list+'</div>':'<p class="section-note">No app is hidden.</p>'):'<p class="notice">The TV’s apps are listed here once the Vetro launcher has run.</p>';
 var tvs=tvStoreInstalled(d),storeOn=tvs&&d.appStore!=='samsung';
 var storeText='The store button in All apps opens TV-Store by <a href="https://apps2samsung.com/" target="_blank" rel="noopener noreferrer">Apps2Samsung</a>; Samsung’s store then has a tile of its own in All apps, and opens if TV-Store fails.';
 var store=tvs?optItem('app-store','TV-Store for the store button',storeText,'data-dock-store',storeOn,lock):'<div class="quick-item" data-quick-item="app-store"><div><h3>TV-Store for the store button</h3><p>'+storeText+'</p><div class="quick-state">'+chip('TV-Store is not installed','partial')+'</div></div></div>';
 var changed=replaceControls(box,'<div class="stack"><section class="quick-group row-edit" aria-labelledby="allAppsTitle"><h2 class="section-title" id="allAppsTitle">${sectionIcon('grid')}All apps</h2><div class="quick-item" data-quick-item="allapps"><div><p>Hiding an app here leaves it on the row. To disable or uninstall it, go to Quick settings.</p>'+body+'</div></div></section><section class="quick-group" aria-labelledby="storeTitle"><h2 class="section-title" id="storeTitle">${sectionIcon('bag')}Store button</h2>'+store+'</section></div>',['data-app-visible','data-apps-filter','data-dock-store']);
 if(changed)bindTileIcons(box);
}
// The icon library (github.com/andrearicci93/vetro-icons): its index.json and PNGs are read here, in the browser, and a chosen icon goes
// to the TV as an upload, through the same checks. iconLibFor: the row key whose library is open. The list is version 2 (icons in packs,
// packs/<pack>/icons/<id>.png, an icon known by pack/id) or 1 (one set, icons/<id>.png); with several packs the headings name the pack.
// iconLibPackList: the packs of a version 2 list ({id, name}); iconLibPack: the pack the library shows ('' for all of them).
// packPick and packPlan: Row > Icon library, which gives every tile the icon of the same name from one pack, after a confirm list.
var iconLib=null,iconLibPacks=1,iconLibPackList=[],iconLibPack='',iconLibError=null,iconLibLoading=false,iconLibFor=null,ICON_ID_RE=/^[a-z0-9][a-z0-9-]{0,39}$/;
var packPick='',packPlan=null,packFinding=false,packNote=null;
function iconLibUrl(){var u=dockData&&dockData.iconLibrary;return typeof u==='string'&&(u.indexOf('https://')===0||u.indexOf('http://')===0)?(u.charAt(u.length-1)==='/'?u:u+'/'):null}
function loadIconLib(){
 var base=iconLibUrl();if(!base){iconLibError='No icon library is configured.';return renderTiles()}
 if(iconLibLoading)return;iconLibLoading=true;iconLibError=null;renderTiles();
 return fetch(base+'index.json',{cache:'no-store'}).then(function(r){if(!r.ok)throw Error('The library answered '+r.status);return r.json()}).then(function(d){
  if(!d||d.format!=='vetro-icon-index'||(d.version!==1&&d.version!==2)||!Array.isArray(d.icons))throw Error('The library’s list is not one this Vetro reads');
  var names={},list=[];(d.version===2&&Array.isArray(d.packs)?d.packs:[]).forEach(function(p){if(p&&ICON_ID_RE.test(p.id)&&typeof p.name==='string'&&p.name&&!names.hasOwnProperty(p.id)){names[p.id]=p.name.slice(0,40);list.push({id:p.id,name:names[p.id]})}});
  iconLibPacks=d.version===2?list.length:1;iconLibPackList=list;
  if(iconLibPack&&!names.hasOwnProperty(iconLibPack))iconLibPack='';if(packPick&&!names.hasOwnProperty(packPick))packPick='';
  iconLib=d.icons.filter(function(e){if(!e||!ICON_ID_RE.test(e.id)||typeof e.label!=='string'||!e.label||!Array.isArray(e.keywords))return false;
   if(d.version===1)return e.file==='icons/'+e.id+'.png';
   return names.hasOwnProperty(e.pack)&&e.file==='packs/'+e.pack+'/icons/'+e.id+'.png'}).map(function(e){return {ref:(d.version===2?e.pack+'/':'')+e.id,pack:d.version===2?e.pack:'',packName:names[e.pack]||'',id:e.id,label:e.label,group:e.group,file:e.file,sha256:typeof e.sha256==='string'&&/^[0-9a-f]{64}$/.test(e.sha256)?e.sha256:'',keywords:e.keywords,apps:(Array.isArray(e.apps)?e.apps:[]).filter(function(a){return typeof a==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(a)}).slice(0,20)}});
 }).catch(function(e){iconLibError='Could not read the icon library: '+e.message}).finally(function(){iconLibLoading=false;if(packFinding){packFinding=false;if(iconLib&&!iconLibError)packPlanBuild()}renderTiles()});
}
// The icons of one pack ('' for all of them, and for a version 1 list, which has one set).
function iconsOfPack(pack){return (iconLib||[]).filter(function(e){return !pack||e.pack===pack})}
function packNameOf(id){var p=iconLibPackList.filter(function(x){return x.id===id})[0];return p?p.name:'the library'}
// The pack select: in the library it can say "All packs"; for Row > Icon library it names one pack.
function packSelect(attr,value,all,dis){
 return '<select '+attr+' aria-label="Pack"'+dis+'>'+(all?'<option value="">All packs</option>':'')+iconLibPackList.map(function(p){return '<option value="'+esc(p.id)+'"'+(p.id===value?' selected':'')+'>'+esc(p.name)+'</option>'}).join('')+'</select>';
}
// Words of a name, lowercase, so "HDMI 1 - PlayStation 5" matches "playstation 5" and not "station".
function iconWords(s){return ' '+String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()+' '}
// The library's icons for a tile: first those that list its app (an icon's "apps", Tizen app ids, for an app tile whatever its name),
// then those whose keywords appear in its name as whole words, the longest match first.
function iconSuggestions(name,icons,key){
 var w=iconWords(name),app=typeof key==='string'&&key.indexOf('app:')===0?key.slice(4):null;
 return (icons||[]).map(function(e,i){var best=app&&e.apps&&e.apps.indexOf(app)>=0?1000:0;e.keywords.forEach(function(k){var kw=iconWords(k);if(kw.length>2&&w.indexOf(kw)>=0&&kw.length>best)best=kw.length});return {e:e,score:best,i:i}})
  .filter(function(x){return x.score>0}).sort(function(a,b){return b.score-a.score||a.i-b.i}).map(function(x){return x.e});
}
function iconLibMarkup(key,name,dis,also){
 if(iconLibFor!==key)return '';
 var base=iconLibUrl(),head='<div class="icon-lib" role="group" aria-label="Icon library for '+esc(name)+'"><div class="icon-lib-head"><p class="section-note">Icons from the <a href="https://github.com/andrearicci93/vetro-icons" target="_blank" rel="noopener">Vetro icon library</a>.</p><button data-library-close aria-label="Close the icon library">Close</button></div>';
 if(iconLibLoading||(!iconLib&&!iconLibError))return head+'<p class="section-note">Reading the library…</p></div>';
 if(iconLibError)return head+'<p class="quick-callout">'+esc(iconLibError)+'</p><div class="quick-actions"><button data-library-retry>Try again</button></div></div>';
 var many=iconLibPacks>1&&!iconLibPack,pick=function(e){var t=e.label+(many&&e.packName?' ('+e.packName+')':'');return '<button class="icon-lib-pick" data-library-pick="'+esc(e.ref)+'" data-library-key="'+esc(key)+'"'+dis+' title="'+esc(t)+'"><img alt="" src="'+esc(base+e.file)+'"><span>'+esc(e.label)+'</span></button>'};
 var icons=iconsOfPack(iconLibPack),sugg=iconSuggestions(name+' '+(also||''),icons,key),groups=[],by={};
 icons.forEach(function(e){var g=(many&&e.packName?e.packName+': ':'')+(e.group||'Other');if(!by[g]){by[g]=[];groups.push(g)}by[g].push(e)});
 var filter=iconLibPacks>1?'<div class="row icon-lib-packs"><span>Pack</span>'+packSelect('data-library-pack',iconLibPack,true,'')+'</div>':'';
 return head+filter+(sugg.length?'<h4>Matches “'+esc(name)+'”</h4><div class="icon-lib-grid">'+sugg.map(pick).join('')+'</div>':'')+groups.map(function(g){return '<h4>'+esc(g)+'</h4><div class="icon-lib-grid">'+by[g].map(pick).join('')+'</div>'}).join('')+'</div>';
}
function bytesToBase64(bytes){var s='',i;for(i=0;i<bytes.length;i+=8192)s+=String.fromCharCode.apply(null,Array.prototype.slice.call(bytes,i,i+8192));return btoa(s)}
// A chosen icon: the PNG is fetched here and checked against the list's size and checksum (when the browser can hash), then sent as an upload.
function libraryPng(e){
 var base=iconLibUrl();if(!base)return Promise.reject(Error('no icon library is configured'));
 return fetch(base+e.file,{cache:'no-store'}).then(function(r){if(!r.ok)throw Error('the library answered '+r.status);return r.arrayBuffer()}).then(function(buf){
  if(buf.byteLength>524288)throw Error('the icon is larger than 512 KB');
  var bytes=new Uint8Array(buf),sub=typeof crypto!=='undefined'&&crypto.subtle;
  var checked=sub&&e.sha256?sub.digest('SHA-256',buf).then(function(h){var hex=Array.prototype.map.call(new Uint8Array(h),function(b){return (b<16?'0':'')+b.toString(16)}).join('');if(hex!==e.sha256)throw Error('the icon is not the one the library lists')}):Promise.resolve();
  return checked.then(function(){return bytesToBase64(bytes)});
 });
}
// The upload body for a library icon: the PNG, and which icon it is when the list gives its sha256 (so an update can be found later).
function libraryBody(png,e){var b={png:png};if(e&&e.sha256)b.library={library:e.ref,librarySha:e.sha256};return b}
function useLibraryIcon(key,ref){
 var e=(iconLib||[]).filter(function(x){return x.ref===ref})[0];if(!iconLibUrl()||!e||tileBusy)return;
 tileNote=null;
 return libraryPng(e).then(function(png){return tileCall('Use the '+e.label+' icon',libraryBody(png,e),'/plugins/launcher/api/picture?key='+encodeURIComponent(key))})
  .then(function(ok){if(ok){iconLibFor=null;renderTiles()}}).catch(function(err){tileNote='Could not use the '+e.label+' icon: '+err.message+'.';renderTiles()});
}
// Row > Icon library. The tiles are those of the row and the inputs of the Sources page; each gets the pack's best match for its name,
// and the list is shown before anything changes. A tile with a picture of its own starts unticked, so nothing chosen is replaced unasked.
function packKeys(d){var seen={},out=[];rowNow(d).concat((Array.isArray(d.inputs)?d.inputs:[]).map(function(e){return e&&e.key})).forEach(function(k){if(k&&!seen[k]){seen[k]=true;out.push(k)}});return out}
function packChosen(){return packPick||iconLibPack||(iconLibPackList[0]&&iconLibPackList[0].id)||''}
function packPlanBuild(){
 var d=dockData||{},info=rowTileInfo(d),pack=packChosen(),icons=iconsOfPack(pack);
 packNote=null;
 packPlan={pack:pack,items:packKeys(d).map(function(k){var e=info[k]||{},hit=iconSuggestions(rowName(k,info)+' '+(e.label||''),icons,k)[0];return hit?{key:k,name:rowName(k,info),icon:hit,on:!lookOf(k).picture}:null}).filter(Boolean)};
}
function packPlanRun(){
 if(!packPlan)return;
 var items=packPlan.items.filter(function(x){return x.on}),pack=packPlan.pack;if(!items.length)return;
 return picturesRun(items,'Use '+items.length+(items.length===1?' icon':' icons')+' from '+(iconLibPacks>1?packNameOf(pack):'the icon library'),function(){packPlan=null});
}
// Icons whose library copy changed since they were put on a tile: the look keeps the icon's ref and sha256 (dock.js LIBRARY_REF).
function packUpdates(){
 var looks=dockData&&dockData.looks||{},info=rowTileInfo(dockData||{});
 return Object.keys(looks).map(function(k){var l=looks[k],e=l.library&&(iconLib||[]).filter(function(x){return x.ref===l.library})[0];return e&&e.sha256&&e.sha256!==l.librarySha?{key:k,name:rowName(k,info),icon:e,on:true}:null}).filter(Boolean);
}
function packLibraryLooks(){var looks=dockData&&dockData.looks||{};return Object.keys(looks).filter(function(k){return looks[k].library})}
function packPictureKeys(){var looks=dockData&&dockData.looks||{};return Object.keys(looks).filter(function(k){return looks[k].picture})}
// Every picture the user gave a tile goes (uploads and library icons alike); names stay.
function packReset(){
 var keys=packPictureKeys(),info=rowTileInfo(dockData||{});if(!keys.length||tileBusy)return;
 if(!confirm('Put back the original picture on '+keys.length+(keys.length===1?' tile':' tiles')+'? Pictures you uploaded are removed too; names stay.'))return;
 return picturesRun(keys.map(function(k){return {key:k,name:rowName(k,info),icon:null}}),'Put back the original pictures',function(){packPlan=null});
}
// A list of pictures through the service, one POST each, as one operation: {key, name, icon} (icon null: back to the original).
function picturesRun(items,label,after){
 if(tileBusy||!items.length)return;
 tileBusy=true;tileNote=null;packNote=null;renderTiles();
 var done=0,failed=[],last=null;
 return runUiOperation('tiles',label,'Launcher',null,function(mark){
  return items.reduce(function(p,x){return p.then(function(){
   return (x.icon?libraryPng(x.icon):Promise.resolve(null)).then(function(png){return api('/plugins/launcher/api/picture?key='+encodeURIComponent(x.key),png?libraryBody(png,x.icon):{png:null})}).then(function(r){
    if(!r||r.ok!==true||!Array.isArray(r.tiles))throw Error(r&&r.error||'not confirmed');last=r;done++})
    .catch(function(err){failed.push(x.name+': '+err.message)})})},Promise.resolve()).then(function(){
   if(last&&dockData){dockData.tiles=last.tiles;if(last.looks)dockData.looks=last.looks}
   if(!done)throw Error(failed.join('; '));
   var message=(failed.length?'Saved '+done+' of '+items.length+' pictures on the TV. Not saved: '+failed.join('; ')+'.':label+': saved on the TV.')+(dockData&&dockData.mode==='vetro'?' The launcher shows them the next time it opens.':'');
   mark(message,failed.length?'Partly saved':'Saved');return {state:failed.length?'warning':'success',resultLabel:failed.length?'Partly saved':'Saved',message:message};
  })}).then(function(ok){packNote=ok?null:failed.length&&done?'Some pictures were not saved. See the activity log for why.':'The pictures were not saved. See the activity log for why.';if(done){after();tileIconRev++;loadDock()}})
  .finally(function(){tileBusy=false;renderTiles()});
}
function packPanelMarkup(d,dis){
 var many=iconLibPacks>1,pick=many?'<div class="row icon-lib-packs"><span>Pack</span>'+packSelect('data-pack-choice',packChosen(),false,dis)+'</div>':'';
 var intro='<p>Gives each tile on the row, and each input, the icon of the same name from '+(many?'one pack':'the <a href="https://github.com/andrearicci93/vetro-icons" target="_blank" rel="noopener">Vetro icon library</a>')+'.</p>';
 var body;
 if(packFinding)body='<p class="section-note">Reading the library…</p>';
 else if(!packPlan)body=(iconLibError&&!iconLib?'<p class="quick-callout">'+esc(iconLibError)+'</p>':'')+'<div class="quick-actions"><button data-pack-find'+dis+'>Find icons</button></div>';
 else if(!packPlan.items.length)body='<p class="section-note">No tile matches an icon in '+(many?esc(packNameOf(packPlan.pack)):'the library')+'.</p><div class="quick-actions"><button data-pack-cancel'+dis+'>Close</button></div>';
 else{
  var base=iconLibUrl(),info=rowTileInfo(d),n=packPlan.items.filter(function(x){return x.on}).length;
  body='<ul class="pack-plan">'+packPlan.items.map(function(x,i){return '<li><label><input type="checkbox" data-pack-item="'+i+'"'+(x.on?' checked':'')+dis+' aria-label="'+esc('Use the '+x.icon.label+' icon for '+x.name)+'">'+rowIcon(info[x.key]||{key:x.key})+'<span class="pack-arrow" aria-hidden="true">→</span><img class="tile-pic pack-new" alt="" src="'+esc(base+x.icon.file)+'"><span class="pack-name">'+esc(x.name)+'<small>'+esc(x.icon.label)+(lookOf(x.key).picture?' · has its own picture':'')+'</small></span></label></li>'}).join('')+'</ul>'+
   '<div class="quick-actions"><button class="primary" data-pack-apply'+(dis||!n?' disabled':'')+'>'+(n?'Use '+n+(n===1?' icon':' icons'):'Use the icons')+'</button><button data-pack-cancel'+dis+'>Cancel</button></div>';
 }
 return '<section class="quick-group" aria-labelledby="rowIconsTitle"><h2 class="section-title" id="rowIconsTitle">${sectionIcon('icons')}Icon library</h2><div class="quick-item" data-quick-item="icon-pack"><div><h3>'+(many?'One pack for every tile':'Icons for every tile')+'</h3>'+intro+pick+body+(packNote?'<p class="quick-callout">'+esc(packNote)+'</p>':'')+'</div></div>'+packPicturesMarkup(dis)+'</section>';
}
// The pictures the tiles have now: library icons with a newer copy in the library (Check for updates, then Update), and one button that
// puts back every original picture.
function packPicturesMarkup(dis){
 var pics=packPictureKeys().length,lib=packLibraryLooks().length;if(!pics)return '';
 var text=pics+(pics===1?' tile has':' tiles have')+' a picture of '+(pics===1?'its':'their')+' own'+(lib?(lib===pics?', all from the library':', '+lib+' from the library'):'')+'.',upd='',acts='';
 if(lib){
  if(iconLibLoading&&!packFinding)upd='<p class="section-note">Reading the library…</p>';
  else if(!iconLib)acts+='<button data-pack-check'+dis+'>Check for updates</button>';
  else{var ups=packUpdates();
   if(ups.length){upd='<p class="section-note">The library has a newer icon for '+esc(ups.map(function(x){return x.name}).join(', '))+'.</p>';acts+='<button class="primary" data-pack-update'+dis+'>Update '+ups.length+(ups.length===1?' icon':' icons')+'</button>'}
   else upd='<p class="section-note">The library icons are up to date.</p>'}
 }
 acts+='<button data-pack-reset'+dis+'>Use the original pictures</button>';
 return '<div class="quick-item" data-quick-item="icon-pictures"><div><h3>Pictures on the tiles</h3><p>'+text+'</p>'+upd+'<div class="quick-actions">'+acts+'</div></div></div>';
}
var TILE_ACTIONS=[['key','Switch input or press a key'],['launch','Open an app'],['mqtt','Send an MQTT message']];
var TILE_KEY_OPTIONS=${JSON.stringify(keyOptions())},TILE_KEY_LABELS=${JSON.stringify(sendKeyLabels)};
// Names and pictures are kept by the tile's row key (app:, live:, source:, tile:), so the same upload serves an app, an input or a custom tile.
function pictureUrl(key){return '/plugins/launcher/api/picture?key='+encodeURIComponent(key)+'&v='+tileIconRev}
function lookOf(key){return dockData&&dockData.looks&&dockData.looks[key]||{}}
function tileActionText(a){return a.type==='key'?(TILE_KEY_LABELS[a.key]||a.key):a.type==='launch'?'Open '+customName(a.appId):'MQTT to '+a.topic}
function tileActionRow(a,i,count){
 var type='<select data-tile-action-type="'+i+'" aria-label="Action '+(i+1)+'">'+TILE_ACTIONS.map(function(t){return '<option value="'+t[0]+'"'+(a.type===t[0]?' selected':'')+'>'+t[1]+'</option>'}).join('')+'</select>';
 var value=a.type==='key'?'<select data-tile-key="'+i+'" aria-label="Key for action '+(i+1)+'"><option value="">Select a key…</option>'+TILE_KEY_OPTIONS+'</select>'
  :a.type==='launch'?'<select data-tile-app="'+i+'" aria-label="App for action '+(i+1)+'">'+$('targetApp').innerHTML+'</select>'
  :'<input data-tile-topic="'+i+'" aria-label="MQTT topic for action '+(i+1)+'" placeholder="Topic, for example vetro/tiles" maxlength="120" value="'+esc(a.topic||'')+'"><input data-tile-payload="'+i+'" aria-label="MQTT payload for action '+(i+1)+'" placeholder="Payload (optional)" maxlength="256" value="'+esc(a.payload||'')+'">';
 return '<div class="row tile-action">'+type+value+(count>1?'<button type="button" data-tile-action-remove="'+i+'">Remove</button>':'')+'</div>';
}
// What the editor holds now, read from its fields: adding or removing an action draws the editor again, and nothing typed is lost.
function tileFormRead(){
 var box=$('dockRow');if(!tileEdit||!box||!box.querySelector)return;var n=box.querySelector('[data-tile-name]');if(n)tileEdit.label=n.value;
 tileEdit.actions=tileEdit.actions.map(function(a,i){
  var t=box.querySelector('[data-tile-action-type="'+i+'"]'),type=t?t.value:a.type,o={type:type},f;
  if(type==='key'){f=box.querySelector('[data-tile-key="'+i+'"]');o.key=f?f.value:a.key||''}
  else if(type==='launch'){f=box.querySelector('[data-tile-app="'+i+'"]');o.appId=f?f.value:a.appId||''}
  else{f=box.querySelector('[data-tile-topic="'+i+'"]');o.topic=f?f.value.trim():a.topic||'';f=box.querySelector('[data-tile-payload="'+i+'"]');o.payload=f?f.value:a.payload||''}
  return o});
}
function renderTiles(){
 markDrafts();
 var d=dockData;
 if(!d){['dockRow','dockApps'].forEach(function(id){paint($(id),'<div class="panel"><p class="notice">'+esc(dockError||'Reading…')+'</p></div>')});return}
 renderRow(d);if(dockTab==='apps')renderApps(d);
}
function bindTileIcons(box){
 // A tile with no icon file (the launcher draws its letter then): the same letter here, not a broken picture.
 if(box.querySelectorAll)Array.prototype.forEach.call(box.querySelectorAll('img[data-letter]'),function(img){img.onerror=function(){var sp=document.createElement('span');sp.className='tile-pic';sp.setAttribute('aria-hidden','true');sp.textContent=img.dataset.letter||'?';if(img.parentNode)img.parentNode.replaceChild(sp,img)}});
}
// One tile change through the service; the answer carries the saved list, which the page then shows.
function tileCall(label,body,url){
 if(tileBusy)return;tileBusy=true;tileNote=null;renderTiles();
 return runUiOperation('tiles',label,'Launcher',null,function(mark){return api(url||'/plugins/launcher/api/tiles',body).then(function(d){
  if(!d||d.ok!==true||!Array.isArray(d.tiles))throw Error(d&&d.error||'The tile change was not confirmed');
  if(dockData){dockData.tiles=d.tiles;if(d.looks)dockData.looks=d.looks}
  var message=label+': saved on the TV.'+(dockData&&dockData.mode==='vetro'?' The launcher shows it the next time it opens.':'');
  mark(message,'Saved');return {state:'success',resultLabel:'Saved',message:message};
 })}).then(function(ok){if(ok){tileEdit=null;tileAsk=null;if(url==='/plugins/launcher/api/name')lookEdit=null;tileIconRev++;loadDock()}else tileNote='The change was not saved. See the activity log for why.';return ok}).finally(function(){tileBusy=false;renderTiles()});
}
function saveTileForm(){
 tileFormRead();var t=tileEdit;if(!t)return;
 if(!t.label.trim()){tileNote='Give the tile a name.';return renderTiles()}
 var bad=t.actions.filter(function(a){return a.type==='key'?!a.key:a.type==='launch'?!a.appId:!a.topic});
 if(bad.length){tileNote='Every action needs a key, an app or an MQTT topic.';return renderTiles()}
 var body={action:'save',tile:{label:t.label.trim(),actions:t.actions}};if(t.id)body.tile.id=t.id;
 return tileCall(t.id?'Save tile '+t.label.trim():'Add tile '+t.label.trim(),body);
}
function uploadPicture(key,file){
 if(!file)return;
 if(file.size>524288){tileNote=file.name+' is larger than 512 KB.';return renderTiles()}
 var rd=new FileReader();
 rd.onload=function(){var url=String(rd.result),comma=url.indexOf(',');tileCall('Change the picture',{png:comma>=0?url.slice(comma+1):''},'/plugins/launcher/api/picture?key='+encodeURIComponent(key))};
 rd.onerror=function(){tileNote='Could not read '+file.name+'.';renderTiles()};
 rd.readAsDataURL(file);
}
function setDock(action,label,extra){
 if(dockBusy)return;dockBusy=true;customConfirm=false;renderDock();renderUi();   // the Overview's and the displays' switches lock too
 return runUiOperation('dock',label,'Launcher',null,function(mark){return api('/dock',Object.assign({action:action},extra||{})).then(function(d){
  dockSeq++;dockData=d;launcherEnabled=launcherOn(d);dockError=null;if(action==='cards'){cardsDraft=null;cardsPick=null}if(action==='row')rowDraft=null;if(/^(enable|disable)(Custom)?$/.test(action))homePick=null;
  var lookName={nameLabels:'Name of the selected tile',showOnWake:'Open at wake',sourcesPage:'Sources page',controlCenterHint:'“Control center” under the bar'}[action];
  var message=action==='row'?'Row saved on the TV.':action==='allAppsHidden'?'All apps saved on the TV.':action==='clock'?'Clock '+(d.clock==='12'||d.clock==='24'?d.clock+'-hour':'off')+(d.enabled?'; the launcher was restarted.':'; it applies when the launcher is on.'):lookName?lookName+' '+(d[action]!==false&&d[action]!==undefined?'on':'off')+(d.enabled?'; the launcher was restarted.':'; it applies when the launcher is on.'):action==='appStore'?'All apps now opens '+(d.appStore==='samsung'?'Samsung’s store':'TV-Store')+(d.enabled?'; the launcher was restarted.':'.'):action==='enableCustom'?'Custom launcher on'+(d.running?' and running':'')+'. Press Home on the remote to open it.':action==='disableCustom'?'Custom launcher off. Home opens Samsung Home.':action==='enable'?'Launcher on'+(d.running?' and running':'')+'. Press Home on the remote to open it.':action==='disable'?'Launcher off. Home opens Samsung Home.':action==='showHomeSources'||action==='useSourceImages'?'Source preference saved; '+(d.enabled?'the launcher was restarted.':'the preview was updated.'):action==='fixTizenTube'?'Fix TizenTube '+(d.fixTizenTube?'on':'off')+(d.enabled?'; the launcher was restarted with the new list.':'; it applies when the launcher is on.'):action==='noMotion'?'Reduce motion '+(d.noMotion?'on':'off')+(d.enabled?'; the launcher was restarted.':'; it applies when the launcher is on.'):action==='closeIdleHome'?'Close idle Samsung Home '+(d.closeIdleHome!==false?'on':'off')+(d.enabled?'.':'; it applies when the launcher is on.'):action==='resetRow'?'Samsung’s row is back'+(d.enabled?'; the launcher was restarted.':'.'):action==='cards'?'Control center: '+(dockCards(d).length?dockCards(d).map(function(c){return cardInfo(c,d).name}).join(', '):'off')+(d.enabled?'; the launcher was restarted.':d.mode==='custom'?'; it shows in the Vetro launcher only.':'; it applies when the launcher is on.'):action==='customApi'?customName(d.customApp)+(d.customApi?(d.customApiActive?' can control Vetro.':' is allowed; the TV has not applied it yet.'):' no longer controls Vetro.'):action==='receiverVolume'?'Receiver volume '+(d.receiverVolume?'on':'off')+(d.receiverVolume&&!d.receiverVolumeActive?'; it applies once the Volume bar is on and not hidden.':d.enabled||d.mode==='custom'?'; the launcher was restarted.':'.'):action==='bluetoothVolume'?'Bluetooth volume '+(d.bluetoothVolume?'on':'off')+(d.bluetoothVolume&&!d.bluetoothVolumeActive?'. Turn on the Volume bar and choose a visible edge.':'.'):action==='opticalVolume'?'Optical volume '+(d.opticalVolume?'on':'off')+(d.opticalVolume&&!d.opticalVolumeActive?'. Turn on the Volume bar and choose a visible edge.':'.'):action==='volumePill'?'Volume bar '+(d.volumePill?'on.':'off: Samsung’s bar is back.'):action==='numberPad'?'Number pad '+(d.numberPad?'on.':'off: Samsung’s pad is back.'):action==='volumeEdge'?(d.volumeEdge==='hidden'?'The volume bar is hidden: Vol changes the level without a bar':'The volume bar moves to the '+(d.volumeEdge||'left')+' edge')+(d.enabled?'; the launcher was restarted.':'.'):'App list rebuilt and the launcher restarted.';
  mark(message,'Checked on the TV');return {state:'success',resultLabel:'Checked on the TV',message:message};
 })}).then(function(ok){if(!ok)return loadDock()}).finally(function(){dockBusy=false;renderDock();renderQuick();renderUi();if(action==='enableCustom'||action==='disableCustom')loadApps(true);if(action==='row'||action==='allAppsHidden')loadDock()});
}
var tunerData=null,tunerError=null,tunerBusy=false,tunerSeq=0,tunerConfirm=false;
function loadTuner(withDock){if(!dockData&&!withDock)loadDock();var mine=++tunerSeq;return api('/tuner').then(function(d){if(mine===tunerSeq){tunerData=d;tunerError=null}}).catch(function(e){if(mine===tunerSeq)tunerError=e.message}).finally(function(){renderTuner();renderUi()})}
function renderTuner(){
 var box=$('tunerBody');if(!box)return;var d=tunerData;
 if(!d){paint(box,'<p class="notice">'+esc(uiErr(tunerError||'Reading…'))+'</p>');return}
 var unsupported=d.installed&&d.supported===false;
 var state=!d.installed?chip('Not in this package','partial'):unsupported&&!d.enabled?chip('Not available on this TV','partial'):d.enabled?(d.running===true?chip('On · running','on'):d.running===false?chip('On · not running','partial'):chip('On · state unknown','partial')):chip('Off');
 var problem=unsupported?'<p class="quick-callout">'+esc(d.unsupportedReason||'This TV cannot run the tuner.')+'</p>':d.error?'<p class="quick-callout">'+esc(d.error)+'</p>':d.probeError?'<p class="quick-callout">The tuner state could not be read: '+esc(d.probeError)+'</p>':d.enabled&&d.running===false&&d.failures>0?'<p class="quick-callout">Vetro TV Tuner did not start. It will retry. Samsung’s tuner still works.</p>':'';
 var note=d.installed&&d.samsungTunerFound===false?'<p class="section-note">Samsung’s live TV app is missing. Show tuner now still works.</p>':'';
 var confirm=tunerConfirm?'<div class="inline-confirm" role="group" aria-label="Confirm Vetro TV Tuner"><p><strong>Turn on Vetro TV Tuner?</strong> Vetro’s tuner appears over live TV and starts again after a restart. It covers the TV input only. Teletext stays with Samsung’s live TV app.</p><div class="row"><button data-tuner-cancel>Cancel</button><button class="primary" data-tuner-confirm>Turn on Vetro TV Tuner</button></div></div>':'';
 var control=switchMarkup('data-tuner-switch',!!d.enabled,tunerBusy||!d.installed||(unsupported&&!d.enabled),'Vetro TV Tuner');
 var actions='<div class="quick-actions">'+(d.enabled?'<button data-tuner-show '+(tunerBusy||d.running!==true?'disabled':'')+'>Show tuner now</button>':'')+'<button data-tuner-reload>Refresh</button></div>';
 var log=d.log?'<details><summary>Tuner log</summary><pre class="small-mono">'+esc(d.log)+'</pre></details>':'';
 var tk=tunerKeyConflicts();if(tk.length)problem+='<p class="quick-callout">'+(tk.length===1?'A shortcut of yours uses':tk.length+' shortcuts of yours use')+' a key of the tuner: '+tk.map(function(x){return esc(x.key.label)+' ('+esc(x.key.code)+') opens '+esc(ruleName(x.rule))}).join('; ')+'. While the remote interception is on, '+(tk.length===1?'that key goes':'those keys go')+' to the shortcut, not the tuner. Delete the shortcut in the Remapper to free it.</p>';
 var main='<div class="quick-item" data-quick-item="tuner"><div><h3>Vetro TV Tuner</h3><p>Banner, Channel list, Channel pad and TV guide (EPG) over live TV.</p><div class="quick-state">'+state+'</div>'+problem+note+actions+log+'</div>'+control+confirm+'</div>';
 paint(box,main);
}
function setTuner(action,label,extra){
 if(tunerBusy)return;tunerBusy=true;tunerConfirm=false;renderTuner();renderUi();
 return runUiOperation('tuner',label,'Vetro TV Tuner',null,function(mark){return api('/tuner',Object.assign({action:action},extra||{})).then(function(d){
  if(d&&d.installed!==undefined){tunerSeq++;tunerData=d;tunerError=null}
  var message=action==='enable'?'Vetro TV Tuner on'+(d.running?' and running':'')+'. Open live TV on the TV to see it.':action==='disable'?'Vetro TV Tuner off. Samsung’s tuner is back.':'Sent to the TV.';
  mark(message,'Checked on the TV');return {state:'success',resultLabel:'Checked on the TV',message:message};
 })}).then(function(ok){if(!ok)return loadTuner()}).finally(function(){tunerBusy=false;renderTuner();renderUi()});
}
// --- Vetro UI: the launcher, live TV and the on-screen displays (volume bar, number pad) as one page with a tab each. ---
// The rules of what depends on what are shared with the service (vetro-ui.js); the pictures of the displays come from osd-page.js.
${require('./vetro-ui.js').pageSource()}
${require('./osd-page.js').pageSource()}
${require('./remote-icons.js').pageSource()}
var TUNER_SLIDES=${JSON.stringify(tunerPage.slides())},UI_GUIDE_SCENE=${JSON.stringify(tunerPage.guide(true))};
// Slideshows: one picture at a time, the next after a few seconds; it waits while the pointer or the focus is on it, and has a pause
// button and a dot per picture. Only a slideshow that is on screen moves. The index survives the re-render of its tab.
var showState={},uiShowKey=null;
function showreel(id,slides,label){
 var st=showState[id]||(showState[id]={i:0,paused:false,at:Date.now()});if(st.i>=slides.length)st.i=0;
 return '<div class="tshow" data-show="'+id+'" data-count="'+slides.length+'" role="group" aria-roledescription="slideshow" aria-label="'+esc(label)+'"><div class="tshow-stage">'+slides.map(function(sl,i){
  return '<figure class="tuner-shot tshow-slide'+(i===st.i?' is-on':'')+'" data-ms="'+(sl.ms||6000)+'"'+(i===st.i?'':' aria-hidden="true"')+'>'+sl.svg+'<figcaption><strong>'+esc(sl.title)+'</strong>'+(sl.keys?'<span class="tuner-opens">'+sl.keys+'</span>':'')+(sl.text?'<span>'+esc(sl.text)+'</span>':'')+'</figcaption></figure>'}).join('')+
  '</div><div class="tshow-bar"><button type="button" class="tshow-pause" data-show-pause aria-pressed="'+(st.paused?'true':'false')+'" aria-label="'+(st.paused?'Play':'Pause')+' the slideshow">'+(st.paused?'<svg viewBox="0 0 16 16"><path d="M4 2.5v11l9-5.5z"/></svg>':'<svg viewBox="0 0 16 16"><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z"/></svg>')+'</button>'+
  slides.map(function(sl,i){return '<button type="button" class="tshow-dot" data-show-go="'+i+'" aria-label="'+esc(sl.title)+'" aria-current="'+(i===st.i?'true':'false')+'"></button>'}).join('')+'</div></div>';
}
function showGo(box,i){
 var id=box.getAttribute('data-show'),st=showState[id],figs=box.querySelectorAll('.tshow-slide'),dots=box.querySelectorAll('[data-show-go]');if(!st||!figs.length)return;
 st.i=(i+figs.length)%figs.length;st.at=Date.now();
 // The picture shown first is there at once; the next ones fade in.
 for(var k=0;k<figs.length;k++){figs[k].classList.toggle('is-on',k===st.i);figs[k].classList.toggle('is-enter',k===st.i);if(k===st.i)figs[k].removeAttribute('aria-hidden');else figs[k].setAttribute('aria-hidden','true')}
 for(var j=0;j<dots.length;j++)dots[j].setAttribute('aria-current',j===st.i?'true':'false');
 fitPreview();   // a launcher picture is sized once it is shown
}
setInterval(function(){
 if(document.hidden||currentPanel!=='vetroui')return;   // every slideshow is on the Vetro UI page; elsewhere nothing is measured
 var boxes=document.querySelectorAll('.tshow');
 for(var b=0;b<boxes.length;b++){var box=boxes[b],st=showState[box.getAttribute('data-show')];if(!st||st.paused||!box.offsetParent)continue;
  if(box.matches(':hover')||box.matches(':focus-within')){st.at=Date.now();continue}
  var on=box.querySelector('.tshow-slide.is-on'),ms=on?+on.getAttribute('data-ms')||6000:6000;if(Date.now()-st.at>=ms)showGo(box,st.i+1)}
},500);
// The tuner's slideshow (about 50 KB of pictures) is built when its tab first opens; its clock starts now, as before.
showState.tuner={i:0,paused:false,at:Date.now()};
function buildTunerShow(){var b=$('tunerShow');if(b&&!b.firstChild&&!b.innerHTML)b.innerHTML=showreel('tuner',TUNER_SLIDES,'The tuner’s screens')}
document.addEventListener('click',function(e){
 var t=e.target&&e.target.closest?e.target.closest('[data-show-go],[data-show-pause]'):null;if(!t)return;var box=t.closest('.tshow');if(!box)return;
 var st=showState[box.getAttribute('data-show')];if(!st)return;
 if(t.hasAttribute('data-show-go')){showGo(box,+t.getAttribute('data-show-go'));return}
 st.paused=!st.paused;st.at=Date.now();t.setAttribute('aria-pressed',st.paused?'true':'false');t.setAttribute('aria-label',(st.paused?'Play':'Pause')+' the slideshow');
 t.innerHTML=st.paused?'<svg viewBox="0 0 16 16"><path d="M4 2.5v11l9-5.5z"/></svg>':'<svg viewBox="0 0 16 16"><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z"/></svg>';
});
var uiTab='overview',uiInput=null,uiRules=null,uiInterception=null,launcherSwitchAsk=null,osdAsk=null;
var UI_TABS=['overview','launcher','tuner','osd'];
function showUiTab(id){
 uiTab=UI_TABS.indexOf(id)>=0?id:'overview';
 document.querySelectorAll('[data-ui-tab]').forEach(function(b){var on=b.dataset.uiTab===uiTab;b.setAttribute('aria-selected',on);b.tabIndex=on?0:-1});
 UI_TABS.forEach(function(k){var p=$('uiPanel-'+k);if(p)p.hidden=k!==uiTab});
 revealTab($('utab-'+uiTab));
 if(uiTab==='launcher')setTimeout(fitPreview,0);
 if(uiTab==='tuner')buildTunerShow();
}
var uiInputError=null;   // a failed read is said, not shown as a read still in progress
function loadUiInput(){
 return Promise.all([
  api('/input').then(function(d){uiInput=d;uiInputError=null}).catch(function(e){uiInput=null;uiInputError=e.message||'no answer'}),
  api('/remap').then(function(d){uiRules=Array.isArray(d.rules)?d.rules:[];uiInterception=d.interception||null}).catch(function(e){if(!uiInputError)uiInputError=e.message||'no answer'})
 ]).then(renderUi);
}
function loadVetroUi(){showUiTab(uiTab);return Promise.all([loadDock(),loadTuner(true),loadUiInput(),loadTvLanguage()]).then(renderUi)}   // loadTuner(true): the launcher is read here, once (each read is a root command on the TV)
function renderUi(){renderOverview();renderOsd()}
// A bundled part switched off in Vetro Shards answers \u201c... is not running\u201d: say where to turn it back on.
function uiErr(m){return /is not running/.test(String(m))?String(m).split(' is not running')[0]+' is switched off in Vetro Shards. Turn it on there to use this part.':m}
function uiState(d,on){return !d.installed?chip('Not in this package','partial'):on?(d.running===true?chip('On · running','on'):d.running===false?chip('On · not running','partial'):chip('On · state unknown','partial')):chip('Off')}
function ruleName(r){var a=(r.actions||[])[0]||{};return a.type==='launch'?appLabel(inventory.find(function(x){return x.appId===a.appId})||{appId:a.appId}):a.type==='screenoff'?'Turn off screen':a.type==='none'?'Nothing (key off)':a.key||a.type||'?'}
function uiNeedNotes(part){
 var d=dockData;if(!d)return '';var n=uiNeeds(part,d,uiInput),out='';
 if(n.indexOf('launcher')>=0)out+=chip('Needs a launcher','partial');
 if(n.indexOf('interception')>=0)out+=chip('Needs the remote interception','partial');
 if(n.indexOf('listening')>=0)out+=chip('Paused: the Remapper is listening','partial');
 var c=uiConflicts(uiRules||[],uiKeysOf(part));if(c.length)out+=chip(c.length+' shortcut'+(c.length===1?'':'s')+' of yours on the same key'+(c.length===1?'':'s'),'partial');
 return out;
}
// One row of the overview: what the part is, its state, its switch (or the place where it is chosen).
function uiRow(id,title,text,state,control,tab,sub){
 return '<div class="quick-item" data-quick-item="ui-'+id+'"><div><h3>'+title+'</h3><p>'+text+'</p><div class="quick-state">'+state+'<button class="ui-open" data-ui-open="'+tab+'"'+(sub?' data-dock-open="'+sub+'"':'')+'>'+(id==='launcher'?'Choose':'Details')+'</button></div></div>'+control+'</div>';
}
// Where the volume bar is, for the slides: an edge, or hidden (the level changes, nothing is drawn).
// Where the TV's sound goes (dockData.audioOutput: Samsung's speaker selection, ext_volume, whether mbr-daemon runs) and what Vetro's
// Volume bar does there: one muted sentence, a permanent caveat. A receiver on HDMI and the optical outputs get Vol back from Samsung
// (OutputPickerModel.VetroSetsLevel): an optical soundbar follows Samsung's universal remote or Q-Symphony, not the TV's level (S95C,
// S90D, S90F, 2026-11-20).
var AUDIO_OUTPUT_NAMES={1:'the optical output',5:'Bluetooth headphones or a speaker',6:'dual Bluetooth audio',2:'a receiver or soundbar on HDMI',3:'Sound Share',4:'a Wi-Fi speaker',8:'the TV and a receiver on HDMI',9:'the TV and the optical output',10:'the TV and a Wi-Fi speaker',11:'the optical output (centre mode)',12:'a receiver on HDMI (centre mode)',13:'headphones',14:'the line out',15:'a USB headset',16:'the TV and a Wi-Fi speaker',17:'the TV and a receiver on HDMI',18:'the TV and the optical output',19:'Auracast'};
function audioOutputNote(d){
 var a=d&&d.audioOutput,sel=a&&a.selection,name=AUDIO_OUTPUT_NAMES[sel];if(!name)return null;
 var rest=' The number pad, the launcher and the Control center work as usual.';
 if([2,8,12,17].indexOf(sel)>=0)return {text:sel===2&&d.receiverVolumeActive?'Sound goes to '+name+'. Vol and Mute still pass to it through Samsung. Receiver volume is on (experimental). Vetro shows the current level only if the receiver confirms it. Samsung’s bar may appear first.'+rest:'Sound goes to '+name+'. Vol and Mute pass to it through Samsung, so Samsung’s bar shows its level and Vetro’s bar stays away.'+rest};
 if(sel===5&&d.bluetoothVolumeActive)return {text:'Sound goes to '+name+'. Vol still passes to Samsung. Bluetooth volume is on (experimental). Vetro shows the level when it changes. Mute stays with Samsung, and Samsung’s bar may appear first.'+rest};
 if(sel===5||sel===6)return {text:'Sound goes to '+name+'. Vol and Mute pass to Samsung, which sets the level of the Bluetooth device, so Samsung’s bar shows and Vetro’s bar stays away.'+rest};
 if(sel===1&&d.opticalVolumeActive)return {text:'Sound goes to '+name+'. Vol and Mute still pass to Samsung. Optical volume is on (experimental). Vetro shows the level the TV reports, or only + or − when it detects a command. Samsung’s bar may appear first.'+rest};
 if([1,9,11,18].indexOf(sel)>=0)return {text:(sel===9||sel===18?'Sound plays on '+name:'Sound goes to '+name)+'. Vol and Mute pass to Samsung, which drives the soundbar (by infrared or Q-Symphony), so Samsung’s bar shows and Vetro’s bar stays away.'+rest};
 return {text:'Sound goes to '+name+'. Vetro’s bar changes the TV’s own level; whether '+name+' follows it has not been tried. If Vol stops working, turn the Volume bar off.'};
}
function audioOutputMarkup(d){var n=audioOutputNote(d);return n?'<p class="notice" data-audio-note>'+esc(n.text)+'</p>':''}
function edgeText(edge){return edge==='hidden'?'Hidden: Vol changes the level, no bar.':''}
// The Overview's slideshow: what each part puts on the screen, with the key that brings it up.
function overviewSlides(d){
 var edge=d&&d.volumeEdge||'left';
 return [
  {title:'Vetro launcher',keys:remoteKey('home','Home'),text:(d&&d.sourcesPage===false)?'':'Up opens Sources.',svg:lpMarkup(d||{},'lp-rise'),ms:6500},
  {title:'TV guide',keys:remoteKey('pad-up','Up'),text:'On live TV.',svg:UI_GUIDE_SCENE,ms:8000},
  {title:'Volume bar',keys:remoteKey('rocker-vol-up','Vol +'),text:edgeText(edge),svg:osdVolumePreview(edge,62)},
  {title:'Number pad',keys:remoteKey('color-123','123'),text:'',svg:osdPadPreview()},
  {title:'Control center',keys:remoteKey('pad-down','Down'),text:'From the launcher.',svg:osdTasksPreview()}
 ];
}
// The language of what Vetro draws on the TV (tv-language.js); this page's own language is at the foot of the side menu.
var tvLanguage=null,tvLanguageBusy=false,TV_LANGUAGES=[['auto','Same as the TV’s menu'],['en','English'],['cs','Čeština']];
function loadTvLanguage(){return api('/tv-language').then(function(d){tvLanguage=d.language}).catch(function(){tvLanguage=null})}
function tvLanguageMarkup(){
 if(!tvLanguage)return '';
 return '<section class="quick-group" aria-label="Language on the TV"><div class="quick-item"><div><h3>Language on the TV</h3><p>The launcher, its Control center and number pad, and Vetro TV Tuner.</p></div><select data-tv-language aria-label="Language on the TV"'+(tvLanguageBusy?' disabled':'')+'>'+TV_LANGUAGES.map(function(l){return '<option value="'+l[0]+'"'+(l[0]===tvLanguage?' selected':'')+'>'+l[1]+'</option>'}).join('')+'</select></div></section>';
}
function setTvLanguage(value){
 if(tvLanguageBusy)return;tvLanguageBusy=true;renderOverview();
 return runUiOperation('tvLanguage','Change the language on the TV','Vetro UI',null,function(){return api('/tv-language',{language:value}).then(function(d){
  tvLanguage=d.language;if(d.warning)return {state:'warning',message:d.warning};
  return {message:d.restarted?'Language saved; what was on has restarted.':'Language saved; it applies when the launcher or the tuner is on.'};
 })}).finally(function(){tvLanguageBusy=false;renderOverview()});
}
function renderOverview(){
 var box=$('uiOverview');if(!box)return;var d=dockData,t=tunerData,rows=[],home=[];
 if(!d)home.push(uiRow('launcher','Launcher','What the Home key opens.',chip(dockError?'Not available':'Reading…','partial')+(dockError?'<p class="quick-callout">'+esc(uiErr(dockError))+'</p>':''),'','launcher'));
 else{
  var mode=uiLauncherMode(d),what=mode==='vetro'?'the Vetro launcher':mode==='custom'?esc(customName(d.customApp)):'Samsung’s Home';
  home.push(uiRow('launcher','Launcher','The Home key opens '+what+'.',mode==='off'?chip('Samsung’s Home'):uiState(d,true)+(mode==='custom'?chip('Custom launcher'):''),
   switchMarkup('data-ui-launcher',mode==='vetro',dockBusy||!d.installed,'Vetro launcher'),'launcher','settings'));
 }
 if(!t)rows.push(uiRow('tuner','Live TV','Vetro’s own tuner, guide included.',chip(tunerError?'Not available':'Reading…','partial')+(tunerError?'<p class="quick-callout">'+esc(uiErr(tunerError))+'</p>':''),'','tuner'));
 else{
  var unsup=t.installed&&t.supported===false;
  rows.push(uiRow('tuner','Live TV','Banner, Channel list and TV guide over live TV.',(unsup&&!t.enabled?chip('Not available on this TV','partial'):uiState(t,!!t.enabled))+(unsup?'<p class="quick-callout">'+esc(t.unsupportedReason||'This TV cannot run the tuner.')+'</p>':''),
   switchMarkup('data-ui-tuner',!!t.enabled,tunerBusy||!t.installed||(unsup&&!t.enabled),'Live TV'),'tuner'));
 }
 if(d){
  var cc=dockCards(d);
  home.push(uiRow('tasks','Control center','Down on the apps row: up to '+(d.maxCards||4)+' cards'+(cc.length?' ('+cc.map(function(c){return esc(cardInfo(c,d).name)}).join(', ')+')':'')+'.',chip(cc.length?'On':'Off',cc.length?'on':'')+(cc.length&&uiLauncherMode(d)!=='vetro'?chip('Needs the Vetro launcher','partial'):''),switchMarkup('data-ui-tasks',cc.length>0,dockBusy||!d.installed,'Control center'),'launcher','cards'));
  rows.push(uiRow('volume','Volume bar','Vol and Mute show Vetro’s bar instead of Samsung’s.',chip(d.volumePill?'On':'Off',d.volumePill?'on':'')+(d.volumePill?uiNeedNotes('volume'):''),switchMarkup('data-ui-osd="volumePill"',!!d.volumePill,dockBusy||!d.installed,'Volume bar'),'osd'));
  rows.push(uiRow('pad','Number pad','123 opens Vetro’s pad instead of Samsung’s.',chip(d.numberPad?'On':'Off',d.numberPad?'on':'')+(d.numberPad?uiNeedNotes('pad'):''),switchMarkup('data-ui-osd="numberPad"',!!d.numberPad,dockBusy||!d.installed,'Number pad'),'osd'));
 }
 var rel='<section class="quick-group" aria-labelledby="uiRelTitle"><h2 class="section-title" id="uiRelTitle">${sectionIcon('keys')}How they fit together</h2><ul class="ui-rules">'+
  '<li><strong>One launcher on Home:</strong> Samsung’s Home, the Vetro launcher or another app.</li>'+
  '<li><strong>The Volume bar and Number pad are drawn by the launcher</strong>, so they need one on the Home key.</li>'+
  '<li><strong>Their keys come through the Remapper’s interception</strong>, which Vetro UI turns on for you.</li>'+
  '<li><strong>Vetro UI comes first:</strong> shortcuts on the same key pause after you confirm.</li>'+
  '<li><strong>Live TV runs on its own.</strong></li></ul></section>';
 var key=d?[d.volumeEdge||'left',(d.entries||[]).length,dockCards(d).join('+'),!!d.noMotion,!!d.nameLabels,!!d.useSourceImages].join(','):'none';   // what the pictures show
 // Two boxes: what the Home key opens (the launcher and its Control center), then live TV and the on-screen displays.
 var parts='<section class="quick-group" aria-label="Launcher and Control center">'+home.join('')+'</section><section class="quick-group" aria-label="Live TV, Volume bar and Number pad">'+rows.join('')+'</section>';
 parts+=tvLanguageMarkup();
 if(uiShowKey===key&&box.firstChild&&$('uiParts')){paint($('uiParts'),parts);paint($('uiRel'),rel);return}
 uiShowKey=key;
 box.innerHTML='<div class="dock-layout ui-overview"><div class="dock-left panel"><h3>On your TV</h3><p class="section-note">Sample apps and channels.</p>'+showreel('overview',overviewSlides(d),'What Vetro UI draws on the TV')+'</div><div class="ui-parts" id="uiParts">'+parts+'</div><div id="uiRel">'+rel+'</div></div>';
 setTimeout(fitPreview,0);
}
// Parts switched on but idle while Samsung's Home is the launcher start holding their keys when a launcher comes on: name the
// shortcuts of the user's that would stop running.
function launcherConflictNote(mode){
 if(!dockData||!uiRules)return '';var c=uiConflicts(uiRules,uiKeysWhen(dockData,mode));if(!c.length)return '';
 return '<p class="quick-callout"><strong>'+(c.length===1?'One of your shortcuts stops running':c.length+' of your shortcuts stop running')+'.</strong> '+c.map(function(x){return 'Key '+esc(x.label)+' ('+esc(x.code)+') opens '+esc(ruleName(x.rule))}).join('; ')+': the '+esc(c[0].name.toLowerCase())+' is on and the launcher draws it, and Vetro UI’s keys come first. Turn the '+esc(c[0].name.toLowerCase())+' off in On-screen displays to keep '+(c.length===1?'it':'them')+'.</p>';
}
// Shortcuts of the user's on the tuner's keys: the remote bridge keeps those keys for the shortcut, so the tuner never gets them.
function tunerKeyConflicts(){var codes={};UI_TUNER_KEYS.forEach(function(k){codes[k.code]=k});return (uiRules||[]).filter(function(r){return r.enabled&&r.trigger&&r.trigger.type==='physical'&&codes[String(r.trigger.value)]}).map(function(r){return {key:codes[String(r.trigger.value)],rule:r}})}
function launcherSwitchConfirmMarkup(target){
 if(launcherSwitchAsk!==target||!dockData)return '';
 var from=target==='vetro'?esc(customName(dockData.customApp)):'the Vetro launcher',to=target==='vetro'?'the Vetro launcher':esc(customName(customChosen));
 return '<div class="inline-confirm" role="group" aria-label="Confirm launcher switch"><p><strong>Switch the Home key from '+from+' to '+to+'?</strong> Vetro turns '+from+' off, then '+to+' on. Autorun Smart Hub stays off. If the second step fails, Home opens Samsung Home until you try again.</p><div class="row"><button data-launcher-switch-cancel>Cancel</button><button class="primary" data-launcher-switch-confirm>Switch</button></div></div>';
}
function switchLauncher(target){
 launcherSwitchAsk=null;var id=target==='custom'?customChosen:null;if(!dockData||target==='custom'&&!id)return;
 var first=target==='vetro'?['disableCustom','Turn off the custom launcher']:['disable','Turn off the Vetro launcher'];
 return Promise.resolve(setDock(first[0],first[1])).then(function(){
  if(!dockData||uiLauncherMode(dockData)!=='off'){say('The original launcher is still on.');return}
  return target==='vetro'?setDock('enable','Turn on the Vetro launcher'):setDock('enableCustom','Turn on the custom launcher',{appId:id});
 });
}
function osdConflictMarkup(name){
 if(osdAsk!==name)return '';var c=uiConflicts(uiRules||[],uiKeysOf(name==='volumePill'?'volume':'pad')),part=name==='volumePill'?'volume bar':'number pad';
 return '<div class="inline-confirm" role="group" aria-label="Confirm shortcut conflict"><p><strong>'+(c.length===1?'One of your shortcuts uses':c.length+' of your shortcuts use')+' the same key.</strong> '+c.map(function(x){return 'Key '+esc(x.label)+' ('+esc(x.code)+') opens '+esc(ruleName(x.rule))}).join('; ')+'. While the '+part+' is on, Vetro UI’s keys come first and '+(c.length===1?'this shortcut does':'these shortcuts do')+' not run. '+(c.length===1?'It stays saved and works':'They stay saved and work')+' again when you turn the '+part+' off.</p><div class="row"><button data-osd-cancel>Cancel</button><button class="primary" data-osd-confirm="'+name+'">Turn on anyway</button></div></div>';
}
function osdToggle(name,on,confirmed){
 var label=(on?'Turn on the ':'Turn off the ')+(name==='volumePill'?'volume bar':name==='receiverVolume'?'receiver volume':name==='bluetoothVolume'?'Bluetooth volume':name==='opticalVolume'?'optical volume':'number pad');
 if(name!=='receiverVolume'&&name!=='bluetoothVolume'&&name!=='opticalVolume'&&on&&!confirmed&&uiConflicts(uiRules||[],uiKeysOf(name==='volumePill'?'volume':'pad')).length){osdAsk=name;renderUi();if(uiTab!=='osd')showUiTab('osd');var q=document.querySelector('[data-osd-confirm]');if(q)q.focus();return}
 osdAsk=null;
 return Promise.resolve(setDock(name,label,{on:!!on})).then(loadUiInput);
}
var osdShowKey=null;
function renderOsd(){
 var box=$('osd');if(!box)return;var d=dockData;
 if(!d){osdShowKey=null;box.innerHTML='<div class="panel"><p class="notice">'+esc(uiErr(dockError)||'Reading…')+'</p></div>';return}
 var mode=uiLauncherMode(d),st=uiInput&&uiInput.status,pref=st&&st.preference,anyOn=d.volumePill||d.numberPad;
 var host=mode==='vetro'?'<p class="notice">Drawn by the Vetro launcher.</p>':mode==='custom'?'<p class="notice">Drawn by Vetro while '+esc(customName(d.customApp))+' is the launcher.</p>':
  '<div class="quick-callout"><p>Turn on a launcher to use these displays.</p><div class="quick-actions"><button data-ui-open="launcher" data-dock-open="settings">Choose a launcher</button></div></div>';
 var inter=!uiInput?'<p class="notice">'+(uiInputError?'The remote interception could not be read ('+esc(uiInputError)+'). Open this page again to retry.':'Reading the remote interception…')+'</p>':pref&&pref.enabled?'<p class="notice">Remote interception on'+(uiInterception&&uiInterception.auto?', turned on by Vetro UI':'')+(st.policy&&st.policy.connected?'':' (connecting)')+'. Their keys are locked in the Remapper.</p>':
  '<div class="quick-callout"><p>The remote interception is off'+(anyOn?', so Vol and 123 still go to Samsung':'')+'. It turns on when you switch one of these on'+(uiInterception&&uiInterception.problem?'; last try: '+esc(uiInterception.problem):'')+'.</p><div class="quick-actions"><button data-ui-remote>Open the Remapper</button></div></div>';
 var needs='<section class="quick-group" aria-labelledby="osdNeedsTitle"><h2 class="section-title" id="osdNeedsTitle">${sectionIcon('access')}What they need</h2>'+host+inter+'</section>';
 var edge=d.volumeEdge||'left';
 var vol='<div class="quick-item" data-quick-item="volume-pill"><div><h3>Volume bar</h3><p>Vol and Mute show Vetro’s bar instead of Samsung’s. Samsung handles Vol and Mute for HDMI receivers, optical soundbars and Bluetooth headphones.</p><div class="quick-state">'+chip(d.volumePill?'On':'Off',d.volumePill?'on':'')+(d.volumePill?uiNeedNotes('volume'):'')+'</div><label class="quick-edge">Position <select data-osd-edge aria-label="Volume bar position"'+(dockBusy||!d.installed?' disabled':'')+'>'+['left','right','top','bottom','hidden'].map(function(e){return '<option value="'+e+'"'+(edge===e?' selected':'')+'>'+e.charAt(0).toUpperCase()+e.slice(1)+'</option>'}).join('')+'</select></label>'+audioOutputMarkup(d)+'</div>'+switchMarkup('data-osd="volumePill"',!!d.volumePill,dockBusy||!d.installed,'Volume bar')+osdConflictMarkup('volumePill')+'</div>';
 var rv=d.receiverVolume===true,rvLive=d.receiverVolumeActive===true;
 var recv='<div class="quick-item" data-quick-item="receiver-volume"><div><h3>Receiver volume <span class="state-chip partial">Experimental</span></h3><p>Show the level of an HDMI ARC or eARC receiver when you press Vol or Mute on the TV remote. Samsung still handles the keys. This switch does not enable Anynet+ (HDMI-CEC). Vetro needs a confirmed level and mute state, so Samsung’s bar may appear first or stay on its own. Use the receiver alone with Voice Guide off.</p><div class="quick-state">'+chip(rv?'On':'Off',rv?'on':'')+(rv&&!rvLive?chip('Waits for the Volume bar','partial'):'')+'</div>'+(rv&&!rvLive?'<p class="notice">It starts working once the Volume bar is on and its position is not Hidden.</p>':'')+'</div>'+switchMarkup('data-osd="receiverVolume"',rv,dockBusy||!d.installed,'Receiver volume')+'</div>';
 var bv=d.bluetoothVolume===true,bvLive=d.bluetoothVolumeActive===true;
 var bt='<div class="quick-item" data-quick-item="bluetooth-volume"><div><h3>Bluetooth volume <span class="state-chip partial">Experimental</span></h3><p>Press Vol on the TV remote to see the level reported for one Bluetooth speaker or pair of headphones. Requires absolute volume and Voice Guide off. Samsung still handles Vol and Mute. Samsung’s bar may appear first or stay on screen.</p><div class="quick-state">'+chip(bv?'On':'Off',bv?'on':'')+(bv&&!bvLive?chip('Waits for the Volume bar','partial'):'')+'</div>'+(bv&&!bvLive?'<p class="notice">It starts working once the Volume bar is on and its position is not Hidden.</p>':'')+'</div>'+switchMarkup('data-osd="bluetoothVolume"',bv,dockBusy||!d.installed,'Bluetooth volume')+'</div>';
 var ov=d.opticalVolume===true,ovLive=d.opticalVolumeActive===true;
 var opt='<div class="quick-item" data-quick-item="optical-volume"><div><h3>Optical volume <span class="state-chip partial">Experimental</span></h3><p>Use Vol + or Vol − with Optical as the only output and Voice Guide off. With compatible OneControl soundbars, Vetro can show the TV’s reported level. For infrared commands it detects, Vetro shows only + or −. Samsung handles the keys and mute. Its bar may appear first or remain when data is missing.</p><div class="quick-state">'+chip(ov?'On':'Off',ov?'on':'')+(ov&&!ovLive?chip('Waits for the Volume bar','partial'):'')+'</div>'+(ov&&!ovLive?'<p class="notice">It starts working once the Volume bar is on and its position is not Hidden.</p>':'')+'</div>'+switchMarkup('data-osd="opticalVolume"',ov,dockBusy||!d.installed,'Optical volume')+'</div>';
 var pad='<div class="quick-item" data-quick-item="number-pad"><div><h3>Number pad</h3><p>123 opens Vetro’s pad instead of Samsung’s.</p><div class="quick-state">'+chip(d.numberPad?'On':'Off',d.numberPad?'on':'')+(d.numberPad?uiNeedNotes('pad'):'')+'</div></div>'+switchMarkup('data-osd="numberPad"',!!d.numberPad,dockBusy||!d.installed,'Number pad')+osdConflictMarkup('numberPad')+'</div>';
 // The preview beside the switches, as on the other tabs; drawn again only when the bar moves to another edge.
 if(osdShowKey===edge&&box.firstChild&&$('osdParts')){paint($('osdParts'),vol+recv+bt+opt+pad);paint($('osdNeeds'),needs);return}
 osdShowKey=edge;
 var slides=[{title:'Volume bar',keys:remoteKey('rocker-vol-up','Vol +')+remoteKey('rocker-vol-down','Vol −')+remoteKey('rocker-vol-press','Mute: press VOL'),text:edgeText(edge),svg:osdVolumePreview(edge,35)},
  {title:'Number pad',keys:remoteKey('color-123','123'),text:'',svg:osdPadPreview()}];
 box.innerHTML='<div class="dock-layout ui-osd"><div class="dock-left panel"><h3>Preview</h3>'+showreel('osd',slides,'The on-screen displays')+'</div><div class="quick-group" id="osdParts">'+vol+recv+bt+opt+pad+'</div><div id="osdNeeds">'+needs+'</div></div>';
}
var pluginData=null,pluginError=null,pluginBusy=false;
var pluginView=null;
// One horizontal tab per running plugin that has a page, next to Manage. Plugins no longer add to the sidebar.
function pluginPages(){return pluginData?pluginData.plugins.filter(function(p){return p.ui&&p.state==='running'}):[]}
function renderPluginTabs(){
 var box=$('pluginTabs');if(!box)return;var pages=pluginPages();
 if(pluginView&&!pages.some(function(p){return p.id===pluginView}))showPluginTab(null,true);
 var body=$('pluginsBody'),y=body&&body.getBoundingClientRect&&typeof scrollBy==='function'?body.getBoundingClientRect().top:null,was=box.hidden;
 box.hidden=!pages.length;
 if(y!==null&&was!==box.hidden&&currentPanel==='plugins'){var dy=body.getBoundingClientRect().top-y;if(dy)scrollBy(0,dy)}
 replaceControls(box,[{id:'',label:'Manage'}].concat(pages.map(function(p){return {id:p.id,label:p.ui.label}})).map(function(t){var on=(pluginView||'')===t.id;return '<button type="button" role="tab" data-plugin-tab="'+esc(t.id)+'" id="ptab-'+(t.id?esc(t.id):'manage')+'" aria-controls="'+(t.id?'pluginPage':'pluginsBody')+'" aria-selected="'+on+'" tabindex="'+(on?0:-1)+'">'+esc(t.label)+'</button>'}).join(''),['id']);
}
function showPluginTab(id,quiet){
 pluginView=id||null;
 $('pluginsBody').hidden=!!pluginView;$('pluginPage').hidden=!pluginView;
 $('pluginPage').setAttribute('aria-labelledby','ptab-'+(pluginView||'manage'));
 var p=pluginView?pluginPages().filter(function(q){return q.id===pluginView})[0]:null;
 if(currentPanel==='plugins'){$('pageSubtitle').textContent=p?p.name+' · Shard':titles.plugins[1];$('shardNotice').hidden=!!p}
 if(!pluginView){$('pluginFrame').src='about:blank';if(!quiet)renderPluginTabs();return}
 $('pluginFrame').src='about:blank';
 // The page gets its own session in its URL: a sandboxed frame cannot send the dashboard's sign-in cookie.
 var id2=pluginView;
 api('/plugins/'+encodeURIComponent(id2)+'/session',{}).then(function(d){if(pluginView===id2)$('pluginFrame').src=d.path}).catch(function(e){if(pluginView===id2)$('pageSubtitle').textContent=p.name+' · could not open: '+e.message});
 if(!quiet)renderPluginTabs();
}
// Arrow keys, Home and End move between tabs of any tablist (activation follows focus).
document.addEventListener('keydown',function(e){var t=e.target;if(!t||!t.getAttribute||t.getAttribute('role')!=='tab')return;var list=t.parentNode,tabs=[].slice.call(list.querySelectorAll('[role=tab]')),i=tabs.indexOf(t),n=e.key==='ArrowRight'?i+1:e.key==='ArrowLeft'?i-1:e.key==='Home'?0:e.key==='End'?tabs.length-1:null;if(n===null||i<0||!tabs.length)return;e.preventDefault();var next=tabs[(n+tabs.length)%tabs.length];next.focus();next.click();revealTab(next)});
var pluginSig='',registryChecked=false;
function loadPlugins(force){var changed=true;return api('/plugins').then(function(d){if(!d||!Array.isArray(d.plugins))throw Error('The Shard list is unavailable');var sig=JSON.stringify(d);changed=sig!==pluginSig||pluginError!==null;pluginSig=sig;pluginData=d;pluginError=null;var launcher=(d.bundled||[]).concat(d.plugins).filter(function(p){return p.id==='launcher'})[0];if(launcher&&launcher.detail&&typeof launcher.detail.enabled==='boolean')launcherEnabled=launcher.detail.enabled;if(changed){renderQuick();renderPluginTabs();noticeDots()}}).catch(function(e){changed=pluginError!==e.message;pluginError=e.message}).finally(function(){if(changed||force)renderPlugins()})}
var PLUGIN_WARNING='Plugins are written by third parties, not by the author of Vetro. A plugin runs on your TV with the same access as Vetro itself, and the author takes no responsibility for what any plugin does or for any damage, loss or malfunction that follows. Plugins in the public list are only spot-checked: that is not an audit and does not guarantee that a plugin works, is safe or stays unchanged. A plugin is not sandboxed: whatever permissions it lists, its code runs inside Vetro and can do anything Vetro can, including running commands as root. Permissions are labels that tell you what it says it needs, not limits. A signature from the plugin list shows that the file is the one the list published, not that the code is safe. Install only plugins you trust.';
$('shardNoticeText').textContent=PLUGIN_WARNING;
function verNewer(a,b){var ok=VERSION_RE;if(!ok.test(String(a))||!ok.test(String(b)))return String(a)!==String(b);var x=String(a).split('.'),y=String(b).split('.');for(var i=0;i<Math.max(x.length,y.length);i++){var m=parseInt(x[i]||'0',10),n=parseInt(y[i]||'0',10);if(m!==n)return m>n}return false}
function checksumOk(e){return SHA256_I_RE.test((e&&e.sha256)||'')}
function pluginUpdate(p){var e=((registryData||{}).plugins||[]).filter(function(x){return x.id===p.id})[0];return e&&checksumOk(e)&&verNewer(e.version,p.version)?e:null}
function permName(x){return x==='exec'?'run commands as root':x}
function interceptList(list){return Array.isArray(list)?list.filter(function(a){return a&&typeof a.appId==='string'&&typeof a.label==='string'}):[]}
function interceptKey(list){return JSON.stringify(interceptList(list).map(function(a){return [a.appId,a.label]}))}
function interceptChips(list,conflicts){return interceptList(list).map(function(a){return (conflicts||[]).indexOf(a.appId)>=0?chip('Conflict · '+a.label+' tile','warn'):chip('Intercepts the '+a.label+' app')}).join('')}
function interceptNote(list,conflicts){var l=interceptList(list);if(!l.length)return '';var names=l.map(function(a){return a.label+' ('+a.appId+')'}).join(', ');return '<p class="section-note">'+((conflicts||[]).length?'Two Shards claim this app. Its tile opens the app as usual. Turn one Shard off.':'While it is on, the launcher tile of '+esc(names)+' opens this Shard. If the Shard fails, the tile opens the app.')+'</p>'}
function cardWords(cc){return cc&&typeof cc.label==='string'?' It adds a card to the Control center (“'+cc.label+'”).':''}
function cardKey(cc){return cc&&typeof cc.label==='string'?cc.label:''}
function cardNote(cc){if(!cc||typeof cc.label!=='string')return '';return '<p class="section-note">Adds a Control center card (“'+esc(cc.label)+'”). Enable it in Vetro UI → Launcher → Control center.</p>'+(cc.error?'<p class="row-error">Control center card: '+esc(cc.error)+'</p>':'')}
function interceptWords(list){var l=interceptList(list);return l.length?' It intercepts the launcher tile of '+l.map(function(a){return a.label+' ('+a.appId+')'}).join(', ')+' while it is on.':''}
function trustName(t){return t==='registry'?'From the catalog, signed':t==='file'?'From a file, not signed':'Copied in by hand, not signed'}
function pluginChip(p){return chip(p.state==='invalid'?'Invalid':p.state==='failed'?'Failed':p.state==='suspended'?'Paused':p.state==='running'?'Running':'Off',p.state==='running'?'on':p.state==='failed'||p.state==='invalid'?'warn':'')}
// One muted line under a Shard: who wrote it, what it says it needs, and anything else short.
function shardMeta(author,perms,more){var m=[];if(author)m.push('By '+author);m.push(perms&&perms.length?'Needs: '+perms.map(permName).join(', '):'No special permission');return '<p>'+esc(m.concat(more||[]).join(' · '))+'</p>'}
// The result of an install or a refused file, next to the control that started it: muted when it went well, amber when it needs a look.
function pluginNoteMarkup(at){if(!pluginNote||pluginNoteAt!==at)return '';return pluginNote===pluginNoteOk?'<p class="section-note" role="status">'+esc(pluginNote)+'</p>':'<div class="alert-row" role="status"><p>'+esc(pluginNote)+'</p></div>'}
function renderPlugins(){
 var box=$('pluginsBody');if(!box)return;var d=pluginData;
 if(!d){box.innerHTML=pluginError?'<div class="alert-row" role="alert"><p>Could not read the Shards: '+esc(pluginError)+'</p><button type="button" data-plugin-retry>Try again</button></div>':'<p class="notice">Reading…</p>';return}
 var stale=pluginError?'<div class="alert-row" role="status"><p>Could not refresh the Shards: '+esc(pluginError)+'. What you see may be out of date.</p><button type="button" data-plugin-retry>Try again</button></div>':'';
 var safe=d.safeMode?'<div class="alert-row" role="status"><p>Shards paused after Vetro stopped within a minute of starting twice in a row.</p><button type="button" class="primary" data-plugin-resume '+(pluginBusy?'disabled':'')+'>Resume Shards</button></div>':'';
 var rows=d.plugins.map(function(p){
  var sw=p.state==='invalid'?'':switchMarkup('data-plugin-switch="'+esc(p.id)+'"',p.enabled&&p.state!=='suspended'&&p.state!=='failed',pluginBusy||d.safeMode,p.name);
  var err=p.state==='failed'&&p.lastError?'<p class="row-error">Switched off after repeated errors: '+esc(p.lastError)+'</p>':p.state==='invalid'?'<p class="row-error">Not loaded: '+esc(p.lastError)+'</p>':'';
  var upd=pluginUpdate(p),acts=(upd?'<button type="button" class="text-button" data-registry-install="'+esc(p.id)+'" '+(pluginBusy?'disabled':'')+'>Update to '+esc(upd.version)+'</button>':'')+(p.state==='running'?'':'<button type="button" class="text-button" data-plugin-remove="'+esc(p.id)+'" '+(pluginBusy?'disabled':'')+'>Remove</button>');
  var conflict=(p.interceptConflicts||[]).length?interceptChips(p.intercepts,p.interceptConflicts):'';
  return '<div class="quick-item" data-quick-item="plugin-'+esc(p.id)+'"><div><h3>'+esc(p.name)+' <small>'+esc(p.version||'—')+'</small></h3>'+(p.description?'<p>'+esc(p.description)+'</p>':'')+'<div class="quick-state">'+pluginChip(p)+'<span class="chip">'+esc(trustName(p.trust))+'</span>'+conflict+'</div>'+shardMeta(p.author,p.permissions)+interceptNote(p.intercepts,p.interceptConflicts)+cardNote(p.controlCenter)+err+(acts?'<div class="shard-row-actions">'+acts+'</div>':'')+'</div>'+sw+'</div>';
 }).join('');
 var n=d.plugins.length;
 var installed='<section class="panel" aria-labelledby="pluginInstalledTitle"><div class="shard-card-head"><h2 id="pluginInstalledTitle">Installed'+(n?' <span class="chip">'+n+'</span>':'')+'</h2></div>'+pluginNoteMarkup('installed')+(n?'<p class="section-note" data-shard-memory>Each Shard that is on uses some of the TV’s memory, more with a Control center card. Keep on only the ones you use.</p>':'')+(n?'<div class="shard-list">'+rows+'</div>':'<p class="section-note">None yet. Install one from the catalog; it starts switched off.</p>')+'</section>';
 replaceControls(box,stale+safe+installed+pluginAddPanel(d),['data-plugin-switch','data-plugin-remove','data-registry-install','data-registry-refresh','data-plugin-developer','data-plugin-file','data-plugin-retry','data-plugin-resume','data-shard-more']);
}
var registryData=null,registryError=null,registryLoading=false,pluginNote=null,pluginNoteAt='catalog',pluginNoteOk=null,shardMoreOpen=false;
function registryUrl(){return (pluginData||{}).registry||null}
function loadRegistry(){
 var url=registryUrl();if(!url){registryError='No catalog is configured.';return renderPlugins()}
 registryLoading=true;renderPlugins();
 return fetch(url,{cache:'no-store'}).then(function(r){if(!r.ok)throw Error(r.status===404?'The catalog is not published yet.':'The catalog answered '+r.status);return r.json()}).then(function(d){
  if(!d||d.format!=='vetro-plugin-index'||!Array.isArray(d.plugins))throw Error('The catalog has an unexpected format.');
  d.plugins=d.plugins.filter(function(e){return e&&typeof e.id==='string'&&typeof e.name==='string'&&typeof e.url==='string'});
  registryData=d;registryError=null;
 }).catch(function(e){registryError=e.message==='Failed to fetch'?'Could not reach the catalog. This browser needs internet access.':e.message}).finally(function(){registryLoading=false;renderPlugins();noticeDots()});
}
function pluginAddPanel(d){
 var installed={};d.plugins.forEach(function(p){installed[p.id]=p});
 var ready=registryData&&!registryLoading&&!registryError,body;
 if(registryLoading)body='<p class="notice">Loading the catalog…</p>';
 else if(registryError)body='<div class="alert-row" role="alert"><p>'+esc(registryError)+'</p><button type="button" data-registry-refresh>Try again</button></div>';
 else if(!registryData)body='<div class="quick-actions"><button type="button" data-registry-refresh>Load the catalog</button></div>';
 else body='<p class="section-note">Downloads are checked against the catalog’s '+(d.signed?'signature':'checksum')+'.</p>'+pluginNoteMarkup('catalog')+(registryData.plugins.length?'<div class="shard-list">'+registryData.plugins.map(function(e){
   var have=installed[e.id],same=have&&!verNewer(e.version,have.version),verified=checksumOk(e),unsigned=!d.developer&&(!d.signed||!e.signature);
   var ctrl=same?chip('Installed'):!verified?chip('No checksum'):unsigned?chip('Not signed'):'<button type="button" data-registry-install="'+esc(e.id)+'"'+(pluginBusy?' disabled':'')+'>'+(have?'Update':'Install')+'</button>';
   var more=(have&&!same?['You have '+have.version]:[]).concat(interceptList(e.intercepts).map(function(a){return 'Intercepts the '+a.label+' app'})).concat(e.controlCenter&&e.controlCenter.label?['Adds a card to the Control center']:[]);
   return '<div class="quick-item"><div><h3>'+esc(e.name)+' <small>'+esc(e.version)+'</small></h3>'+(e.description?'<p>'+esc(e.description)+'</p>':'')+shardMeta(e.author,e.permissions,more)+'</div><div class="shard-control">'+ctrl+'</div></div>';
  }).join('')+'</div>':'<p class="section-note">The catalog has no Shards yet.</p>');
 var catalog='<section class="panel" aria-labelledby="pluginCatalogTitle"><div class="shard-card-head"><h2 id="pluginCatalogTitle">Catalog</h2>'+(ready?'<button type="button" class="text-button" data-registry-refresh>Refresh</button>':'')+'</div>'+body+'</section>';
 var more='<details class="shard-more"'+(shardMoreOpen?' open':'')+'><summary data-shard-more>Install from a file or develop a Shard</summary><div class="panel">'+pluginNoteMarkup('file')+'<div class="quick-item"><div><h3>Developer mode</h3><p>Lets you install Shards the catalog has not signed; their code can do anything Vetro can, including running commands as root.'+(d.developerAllowed===false?' Not available in this package: it has no sign-in.':'')+'</p></div>'+switchMarkup('data-plugin-developer',d.developer,pluginBusy||d.developerAllowed===false,'Developer mode')+'</div><div class="quick-actions"><label class="file-pick file-button"><input type="file" data-plugin-file'+(!d.developer?' disabled':'')+'><span>Choose a Shard file</span></label></div>'+(!d.developer?'<p class="section-note">Turn on Developer mode to choose a file.</p>':'')+'<p class="section-note">To write and package your own Shard, read the <a href="https://github.com/andrearicci93/vetro/blob/main/app/docs/plugins.md" target="_blank" rel="noopener noreferrer">Guide ↗</a>.</p></div></details>';
 return catalog+more;
}
function confirmPlugin(what){return confirm(what+' Third-party code, not audited. Install it only if you trust its author. Continue?')}
function installBundle(text,sha,label,opts){
 opts=opts||{};var sigHeader=opts.signature?{'X-Vetro-Sha256':sha||'','X-Vetro-Signature':opts.signature}:{'X-Vetro-Sha256':sha||''};if(pluginBusy)return;pluginBusy=true;pluginNote=null;renderPlugins();
 var enableUrl=opts.rerun?'/plugins/'+encodeURIComponent(opts.rerun)+'/enable':null;
 return runUiOperation('plugin-install',label,'Vetro Shards',null,function(mark){
  return (opts.rerun?api('/plugins/'+encodeURIComponent(opts.rerun)+'/disable',{}):Promise.resolve()).then(function(){
   return fetch('/plugins/install',{method:'POST',credentials:'same-origin',headers:sigHeader,body:text}).then(function(r){return r.json().then(function(d){if(!r.ok||d.ok===false)throw Error(d.error||'Install failed');if(d.plugin&&d.plugin.state==='invalid')throw Error('Installed, but not valid: '+d.plugin.lastError);return d})});
  }).then(function(d){
   var same=function(a,b){return JSON.stringify((a||[]).slice().sort())===JSON.stringify((b||[]).slice().sort())};
   var msg=label+' done. SHA-256 '+d.sha256.slice(0,16)+'…';
   if(opts.rerun&&d.plugin&&same(d.plugin.permissions,opts.perms)&&d.plugin.state==='stopped')return api(enableUrl,{}).then(function(r){
    if(r&&r.plugin&&r.plugin.state==='failed')msg+=' The new version could not start ('+r.plugin.lastError+'), so it is switched off.';
    else msg+=' It is running again.';
    pluginNote=msg;if(!/could not start/.test(msg))pluginNoteOk=msg;mark(msg,'Installed');return {resultLabel:'Installed',message:msg}});
   msg+=opts.rerun?' The update needs different permissions or failed to load. Review the Shard before turning it on.':' It is switched off.';
   pluginNote=msg;if(!opts.rerun)pluginNoteOk=msg;mark(msg,'Installed');return {resultLabel:'Installed',message:msg};
  },function(err){
   // The install was refused, so the old version is still on disk: put it back as it was.
   if(!opts.rerun)throw err;
   return api(enableUrl,{}).then(function(){throw Error(err.message+'. The previous version is running again.')},function(){throw Error(err.message+'. The Shard stays switched off.')});
  });
 }).finally(function(){pluginBusy=false;loadPlugins(true)});
}
function installFromRegistry(id){
 var e=((registryData||{}).plugins||[]).filter(function(x){return x.id===id})[0];if(!e||pluginBusy)return;
 if(!checksumOk(e)){pluginNote='The catalog gives no SHA-256 for '+e.name+', so it is not installed.';return renderPlugins()}
 var url;try{var u=new URL(e.url,registryUrl());if(u.protocol!=='https:')throw Error('scheme');url=u.href}catch(x){pluginNote='The catalog entry has no valid https address.';return renderPlugins()}
 var have=((pluginData||{}).plugins||[]).filter(function(q){return q.id===id})[0],upd=!!have;
 var perms=(e.permissions&&e.permissions.length?' It asks for: '+e.permissions.join(', ')+'.':'')+interceptWords(e.intercepts)+cardWords(e.controlCenter);
 if(!confirmPlugin((upd?'Update ':'Install ')+e.name+' '+e.version+(e.author?' by '+e.author:'')+'.'+perms))return;
 pluginBusy=true;renderPlugins();
 return fetch(url,{cache:'no-store'}).then(function(r){if(!r.ok)throw Error('Download answered '+r.status);return r.text()}).then(function(text){pluginBusy=false;var m;try{m=JSON.parse(text).manifest||{}}catch(x){m={}}if(m.id!==e.id||m.version!==e.version){pluginNote='The downloaded file is '+(m.id||'?')+' '+(m.version||'?')+', not '+e.id+' '+e.version+' as the catalog says. Not installed.';return renderPlugins()}if(interceptKey(m.intercepts)!==interceptKey(e.intercepts)){pluginNote='The downloaded file intercepts different apps than the catalog says. Not installed.';return renderPlugins()}if(cardKey(m.controlCenter)!==cardKey(e.controlCenter)){pluginNote='The downloaded file differs from the catalog on the Control center card. Not installed.';return renderPlugins()}return installBundle(text,e.sha256,(upd?'Update ':'Install ')+e.name,{rerun:have&&have.state==='running'?id:null,perms:have&&have.permissions,signature:e.signature||null})}).catch(function(err){pluginBusy=false;pluginNote='Download failed: '+err.message;renderPlugins()});
}
function setPlugin(id,on,label){
 if(pluginBusy)return;pluginBusy=true;renderPlugins();
 return runUiOperation('plugin-'+id,label,'Vetro Shards',null,function(mark){return api('/plugins/'+encodeURIComponent(id)+'/'+(on?'enable':'disable'),{}).then(function(d){if(on&&d&&d.plugin&&d.plugin.state==='failed')throw Error('It could not start: '+d.plugin.lastError);mark(label+' done.','Done');return {resultLabel:'Done',message:label+' done.'}})}).finally(function(){pluginBusy=false;loadPlugins(true)});
}
$('plugins').onchange=function(e){var x=e.target;
 if(x.dataset&&x.dataset.pluginDeveloper!=null){if(pluginBusy)return;pluginNoteAt='file';if(x.checked&&!confirm('Developer mode lets you install Shards the catalog has not signed. Their code can do anything Vetro can, including running commands as root. Turn it on?')){x.checked=false;return}pluginBusy=true;renderPlugins();api('/plugins/developer',{on:x.checked}).then(function(){pluginBusy=false;return loadPlugins(true)}).catch(function(err){pluginBusy=false;pluginNote=err.message;loadPlugins(true)});return}
 if(x.dataset&&x.dataset.pluginFile!=null){var f=x.files&&x.files[0];if(!f)return;x.value='';pluginNoteAt='file';if(!/\\.(vplugin|json)$/i.test(f.name||'')){pluginNote=f.name+' is not a Shard file: choose a .vplugin file.';return renderPlugins()}if(f.size>528384){pluginNote=f.name+' is larger than 512 KB, so it is not a Shard file.';return renderPlugins()}var rd=new FileReader();rd.onload=function(){var fm={};try{fm=JSON.parse(String(rd.result)).manifest||{}}catch(x){}if(confirmPlugin('Install '+f.name+' from an unsigned file. The author’s identity is unverified.'+interceptWords(fm.intercepts)+cardWords(fm.controlCenter)))installBundle(String(rd.result),'','Install '+f.name)};rd.onerror=function(){pluginNote='Could not read '+f.name+'.';renderPlugins()};rd.readAsText(f);return}
 if(!x.dataset||x.dataset.pluginSwitch==null)return;var p=(pluginData.plugins||[]).filter(function(q){return q.id===x.dataset.pluginSwitch})[0];setPlugin(x.dataset.pluginSwitch,x.checked,(x.checked?'Turn on ':'Turn off ')+(p?p.name:x.dataset.pluginSwitch));};
$('pluginTabs').onclick=function(e){var b=e.target.closest&&e.target.closest('[data-plugin-tab]');if(b)showPluginTab(b.dataset.pluginTab)};
$('plugins').onclick=function(e){var t=e.target,ds=t.dataset||{};
 if(ds.registryRefresh!=null)return loadRegistry();
 if(ds.pluginRetry!=null)return loadPlugins(true);
 if(ds.shardMore!=null){var dt=t.closest&&t.closest('details');if(dt)shardMoreOpen=!dt.open;return}
 if(ds.registryInstall){pluginNoteAt=t.closest&&t.closest('[data-quick-item^="plugin-"]')?'installed':'catalog';return installFromRegistry(ds.registryInstall)}
 if(ds.pluginRemove){var rid=ds.pluginRemove;if(pluginBusy)return;if(!confirm('Remove '+rid+'? Its saved settings are deleted too.'))return;pluginBusy=true;pluginNote=null;renderPlugins();return runUiOperation('plugin-remove-'+rid,'Remove '+rid,'Vetro Shards',null,function(mark){return api('/plugins/'+encodeURIComponent(rid)+'/remove',{}).then(function(){mark('Removed '+rid+'.','Removed');return {resultLabel:'Removed',message:'Removed '+rid+'.'}})}).finally(function(){pluginBusy=false;loadPlugins(true)})}
 if(e.target.dataset&&e.target.dataset.pluginResume!=null){if(pluginBusy)return;pluginBusy=true;renderPlugins();api('/plugins/resume',{}).then(function(){pluginBusy=false;return loadPlugins(true)}).catch(function(err){pluginBusy=false;pluginError=err.message;renderPlugins()})}};
setInterval(function(){var a=document.activeElement;if(currentPanel==='plugins'&&!document.hidden&&!pluginBusy&&!(a&&a.dataset&&a.dataset.pluginFile!=null))loadPlugins()},5000);
$('dock').onchange=function(e){var x=e.target;if(!x.dataset)return;
 if(x.dataset.picture!=null){var tf=x.files&&x.files[0];x.value='';return uploadPicture(x.dataset.picture,tf)}
 if(x.dataset.tileActionType!=null){tileFormRead();return renderTiles()}
 if(x.dataset.libraryPack!=null){iconLibPack=x.value;return renderTiles()}
 if(x.dataset.packChoice!=null){packPick=x.value;if(packPlan){packPlanBuild()}return renderTiles()}
 if(x.dataset.packItem!=null){var pi=packPlan&&packPlan.items[+x.dataset.packItem];if(pi)pi.on=!!x.checked;return renderTiles()}
 if(x.dataset.quickToggle!=null)return $('quick').onchange(e);
 if(x.dataset.customApp!=null){customChoice=x.value;customConfirm=false;launcherSwitchAsk=null;renderSettings();return}
 if(x.dataset.appVisible!=null){var vk=x.dataset.appVisible,hk=(Array.isArray((dockData||{}).allAppsHidden)?dockData.allAppsHidden:[]).map(function(e){return e.key}).filter(function(k){return k&&k!==vk});if(!x.checked)hk.push(vk);
  var vn=rowName(vk,rowTileInfo(dockData));return setDock('allAppsHidden',(x.checked?'Show ':'Hide ')+vn+(x.checked?' in All apps':' from All apps'),{keys:hk})}
 if(x.dataset.dockFix!=null)return setDock('fixTizenTube',x.checked?'Turn on Fix TizenTube':'Turn off Fix TizenTube',{on:!!x.checked});
 if(x.dataset.dockCard!=null){var card=x.dataset.dockCard,name=cardInfo(card).name;return setDock('cards',(x.checked?'Turn on the ':'Turn off the ')+name+' card',{cards:cardsWith(dockData||{},card,!!x.checked)})}
 if(x.dataset.dockStore!=null)return setDock('appStore',x.checked?'Use TV-Store in All apps':'Use Samsung’s store in All apps',{store:x.checked?'tvstore':'samsung'});
 if(x.dataset.dockClockOn!=null)return setDock('clock',x.checked?'Turn on the clock':'Turn off the clock',{clock:x.checked?clockDefault():'off'});
 if(x.dataset.dockCardsHint!=null)return setDock('controlCenterHint',x.checked?'Show the Control center name':'Hide the Control center name',{on:!!x.checked});
 if(x.dataset.dockSourcesPage!=null)return setDock('sourcesPage',x.checked?'Turn on the Sources page':'Turn off the Sources page',{on:!!x.checked});
 if(x.dataset.dockNames!=null)return setDock('nameLabels',x.checked?'Show the name of the selected tile':'Hide the name of the selected tile',{on:!!x.checked});
 if(x.dataset.dockStill!=null)return setDock('noMotion',x.checked?'Turn on Reduce motion':'Turn off Reduce motion',{on:!!x.checked});
 if(x.dataset.dockWake!=null)return setDock('showOnWake',x.checked?'Turn on Open at wake':'Turn off Open at wake',{on:!!x.checked});
 if(x.dataset.customApi!=null)return setDock('customApi',(x.checked?'Let ':'Stop ')+customName(dockData&&dockData.customApp)+(x.checked?' control Vetro':' controlling Vetro'),{on:!!x.checked});
 if(x.dataset.dockIdleHome!=null)return setDock('closeIdleHome',x.checked?'Turn on Close idle Samsung Home':'Turn off Close idle Samsung Home',{on:!!x.checked});
 if(x.dataset.dockSourceOption!=null)return setDock(x.dataset.dockSourceOption,(x.checked?'Turn on ':'Turn off ')+({useSourceImages:'Samsung’s pictures for HDMI tiles',connectedSourcesOnly:'Only connected inputs',hideTvSource:'Hide TV'}[x.dataset.dockSourceOption]),{on:!!x.checked});
};
// The search boxes of All apps and Add tile hide the items that do not match; the lists are not drawn again.
$('dock').oninput=function(e){var x=e.target;if(!x.dataset)return;
 if(x.dataset.lookName!=null){lookEdit={key:rowSel,value:x.value};return}
 if(x.dataset.filterList==null)return;var q=x.value.trim().toLowerCase(),box=x.closest&&x.closest('[role="tabpanel"]');
 if(x.dataset.filterList==='add')addQuery=q;else appsQuery=q;
 if(box&&box.querySelectorAll)Array.prototype.forEach.call(box.querySelectorAll('.ap-item'),function(n){n.hidden=!listHit(n.getAttribute('data-name')||'',q)});
};
// A move in the row's draft: what changed is said in the status line, and the focus goes back to the control that moved it.
function focusRow(focus){
 var target=focus&&document.querySelector(focus);
 if(!target||target.disabled)target=document.querySelector('.rs-tile.is-sel')||document.querySelector('[data-row-add-open]');
 if(target)target.focus({preventScroll:true});
}
function setRowDraft(keys,say,focus){
 rowDraft=JSON.stringify(keys)===JSON.stringify(rowSaved(dockData))?null:keys;
 renderTiles();focusRow(focus);$('rowAnnouncement').textContent=say;
}
function moveTile(key,to,focus){
 var keys=rowNow(dockData);
 if(!rowCanMove()||keys.indexOf(key)<0||!keys[to]||keys[to]===key)return;
 rowSel=key;rowAdd=null;
 setRowDraft(rowReorder(keys,key,to),rowName(key,rowTileInfo(dockData))+' moved to position '+(to+1)+'.',focus);
}
// The row's strip: drag a tile to another place. A mouse or a pen drags after a few pixels; a finger holds the tile first (0.28 s),
// so a swipe still scrolls the strip on a phone.
var rowDrag=null,rowDragSkip=0;
function rowReorder(keys,from,to){var out=keys.slice(),i=out.indexOf(from);if(i<0)return out;out.splice(i,1);out.splice(Math.max(0,Math.min(to,out.length)),0,from);return out}
function rowCanMove(){return !!dockData&&homeMode(dockData)==='vetro'&&!dockBusy&&!tileBusy&&!tileEdit&&rowNow(dockData).length>1}
function rowDragMarks(st){if(st.row)[].slice.call(st.row.querySelectorAll('li')).forEach(function(li){li.classList.remove('drop-before');li.classList.remove('drop-after')})}
// Where the tile would go: before the first other tile whose middle is right of the pointer. The strip scrolls near its ends.
function rowDragOver(st,x){
 if(st.bar){var r=st.bar.getBoundingClientRect();if(x<r.left+40)st.bar.scrollLeft-=12;else if(x>r.right-40)st.bar.scrollLeft+=12}
 var others=[].slice.call(st.row.querySelectorAll('[data-row-select]')).filter(function(b){return b!==st.el}),to=others.length,k;
 for(k=0;k<others.length;k++){var q=others[k].getBoundingClientRect();if(x<q.left+q.width/2){to=k;break}}
 rowDragMarks(st);
 if(others.length)others[Math.min(to,others.length-1)].parentNode.classList.add(to<others.length?'drop-before':'drop-after');
 st.to=to;
}
function rowDragStart(st){st.on=true;st.el.classList.add('is-dragging')}
function rowDragMove(st,x){st.el.style.transform='translateX('+Math.round(x-st.x)+'px)';rowDragOver(st,x)}   // along the strip only: it scrolls, and clips what leaves it
function rowDragEnd(st,drop){
 rowDrag=null;clearTimeout(st.timer);rowDragMarks(st);
 if(st.el){st.el.classList.remove('is-dragging');st.el.classList.remove('is-grabbed');st.el.style.transform=''}
 if(!st.on||st.to==null)return;
 rowDragSkip=Date.now()+400;   // the click that follows a drag does not select
 if(drop)moveTile(st.key,st.to);
}
(function(box){
 if(!box||!box.addEventListener||!document.addEventListener)return;
 function tileAt(e){var t=e.target;return t&&t.closest?t.closest('.rs-tile[data-row-select]'):null}
 function begin(e,x,y){var b=tileAt(e);if(!b||!rowCanMove())return null;return {el:b,key:b.getAttribute('data-row-select'),x:x,y:y,row:b.closest('.rs-row'),bar:b.closest('.rs-bar'),on:false,to:null,timer:0}}
 box.addEventListener('pointerdown',function(e){if(e.pointerType==='touch'||e.button!==0)return;var st=begin(e,e.clientX,e.clientY);if(st){st.id=e.pointerId;rowDrag=st}});
 document.addEventListener('pointermove',function(e){var st=rowDrag;if(!st||st.touch||st.id!==e.pointerId)return;if(!st.on){if(Math.abs(e.clientX-st.x)+Math.abs(e.clientY-st.y)<6)return;rowDragStart(st)}rowDragMove(st,e.clientX)});
 document.addEventListener('pointerup',function(e){var st=rowDrag;if(st&&!st.touch&&st.id===e.pointerId)rowDragEnd(st,true)});
 document.addEventListener('pointercancel',function(e){var st=rowDrag;if(st&&!st.touch&&st.id===e.pointerId)rowDragEnd(st,false)});
 box.addEventListener('touchstart',function(e){if(e.touches.length!==1)return;var t=e.touches[0],st=begin(e,t.clientX,t.clientY);if(!st)return;st.touch=true;rowDrag=st;
  st.timer=setTimeout(function(){if(rowDrag!==st)return;rowDragStart(st);st.el.classList.add('is-grabbed');try{if(navigator.vibrate)navigator.vibrate(15)}catch(err){}},280)},{passive:true});
 box.addEventListener('touchmove',function(e){var st=rowDrag;if(!st||!st.touch)return;var t=e.touches[0];
  if(!st.on){if(Math.abs(t.clientX-st.x)>10||Math.abs(t.clientY-st.y)>10){clearTimeout(st.timer);rowDrag=null}return}
  e.preventDefault();rowDragMove(st,t.clientX)},{passive:false});
 box.addEventListener('touchend',function(){var st=rowDrag;if(st&&st.touch)rowDragEnd(st,true)});
 box.addEventListener('touchcancel',function(){var st=rowDrag;if(st&&st.touch)rowDragEnd(st,false)});
 box.addEventListener('contextmenu',function(e){if(tileAt(e))e.preventDefault()});
})($('dock'));
$('dock').onclick=function(e){var b=e.target.closest?e.target.closest('button'):null;if(!b)return;var ds=b.dataset;
 if(ds.dockTab!=null){showDockTab(ds.dockTab);if(!(b.getAttribute&&b.getAttribute('role')==='tab'))focusTab($('dtab-'+dockTab));return}
 if(ds.tileNew!=null){tileEdit={id:null,label:'',actions:[{type:'key',key:''}]};tileAsk=null;tileNote=null;renderTiles();var tn=document.querySelector('[data-tile-name]');if(tn)tn.focus();return}
 if(ds.tileEdit!=null){var te=(dockData&&dockData.tiles||[]).filter(function(t){return t.id===ds.tileEdit})[0];if(!te)return;tileEdit={id:te.id,label:te.label,actions:te.actions.map(function(a){return Object.assign({},a)})};tileAsk=null;tileNote=null;renderTiles();var tf=document.querySelector('[data-tile-name]');if(tf)tf.focus();return}
 if(ds.tileEditCancel!=null){tileEdit=null;tileNote=null;return renderTiles()}
 if(ds.rowSelect!=null){if(Date.now()<rowDragSkip)return;rowSel=ds.rowSelect;rowAdd=null;tileAsk=null;tileNote=null;if(iconLibFor&&iconLibFor!==rowSel)iconLibFor=null;renderTiles();var ps=document.querySelector('[data-row-select="'+rowSel+'"]');if(ps)ps.focus();return}
 if(ds.rowSelectClose!=null){var was=rowSel;rowSel=null;iconLibFor=null;renderTiles();var pc=was&&document.querySelector('[data-row-select="'+was+'"]');if(pc)pc.focus();return}
 if(ds.rowAddOpen!=null){rowAdd=rowAdd?null:'apps';tileNote=null;renderTiles();var pa=document.querySelector(rowAdd?'[data-row-add-kind="apps"]':'[data-row-add-open]');if(pa)pa.focus();return}
 if(ds.rowAddKind!=null){rowAdd=ds.rowAddKind;renderTiles();var pk2=document.querySelector('[data-row-add-kind="'+rowAdd+'"]');if(pk2)pk2.focus();return}
 if(ds.rowAddClose!=null){rowAdd=null;renderTiles();var po=document.querySelector('[data-row-add-open]');if(po)po.focus();return}
 if(ds.rowStep!=null)return moveTile(rowSel,rowNow(dockData).indexOf(rowSel)+Number(ds.rowStep),'[data-row-step="'+ds.rowStep+'"]');
 if(ds.rowOut!=null||ds.rowAdd!=null){
  var rk=rowNow(dockData).slice(),ri=rk.indexOf(rowSel),rn=rowName(ds.rowAdd||rowSel,rowTileInfo(dockData));
  if(ds.rowOut!=null&&ri>=0&&rk.length>1){rk.splice(ri,1);rowSel=rk[Math.min(ri,rk.length-1)];return setRowDraft(rk,rn+' removed from the row.')}
  if(ds.rowAdd!=null&&rk.indexOf(ds.rowAdd)<0&&rk.length<MAX_ROW_TILES){rk.push(ds.rowAdd);rowSel=ds.rowAdd;return setRowDraft(rk,rn+' added at the end of the row.','[data-row-add-kind="'+(rowAdd||'apps')+'"]')}
  return}
 if(ds.rowCancel!=null)return setRowDraft(rowSaved(dockData),'Row changes canceled.');
 if(ds.rowSave!=null){if(!rowDraft||dockBusy)return;focusRow();return setDock('row','Save the launcher row',{row:rowDraft})}
 if(ds.appsFilter!=null){appsFilter=ds.appsFilter;renderTiles();var af=document.querySelector('[data-apps-filter="'+appsFilter+'"]');if(af)af.focus();return}
 if(ds.homeChoice!=null){var hc=ds.homeChoice,cur=dockData?homeMode(dockData):'samsung';homePick=hc===cur?null:hc;customConfirm=false;launcherSwitchAsk=hc==='vetro'&&cur==='custom'?'vetro':null;renderSettings();var hf=document.querySelector('[data-dock-confirm],[data-launcher-switch-confirm],[data-custom-app],[data-home-samsung]');if(!hf||!homePick)hf=document.querySelector('[data-home-choice="'+hc+'"]');if(hf)hf.focus();return}
 if(ds.homeCancel!=null){homePick=null;customConfirm=false;launcherSwitchAsk=null;renderSettings();var hb=document.querySelector('.home-choice [aria-pressed="true"]');if(hb)hb.focus();return}
 if(ds.homeCustomGo!=null){if(!customChosen)return;if(dockData&&homeMode(dockData)==='vetro')launcherSwitchAsk='custom';else customConfirm=true;renderSettings();var hg=document.querySelector('[data-launcher-switch-confirm],[data-custom-confirm]');if(hg)hg.focus();return}
 if(ds.homeSamsung!=null){homePick=null;return setDock(dockData&&homeMode(dockData)==='custom'?'disableCustom':'disable',dockData&&homeMode(dockData)==='custom'?'Turn off the custom launcher':'Turn off the launcher')}
 if(ds.tileActionAdd!=null){tileFormRead();tileEdit.actions.push({type:'mqtt',topic:'',payload:''});return renderTiles()}
 if(ds.tileActionRemove!=null){tileFormRead();tileEdit.actions.splice(+ds.tileActionRemove,1);return renderTiles()}
 if(ds.tileSave!=null)return saveTileForm();
 if(ds.tileDelete!=null){tileAsk=ds.tileDelete;return renderTiles()}
 if(ds.tileCancel!=null){tileAsk=null;return renderTiles()}
 if(ds.tileDeleteConfirm!=null)return tileCall('Delete a tile',{action:'delete',id:ds.tileDeleteConfirm});
 if(ds.pictureRemove!=null)return tileCall('Remove the picture',{png:null},'/plugins/launcher/api/picture?key='+encodeURIComponent(ds.pictureRemove));
 if(ds.lookLibrary!=null){iconLibFor=ds.lookLibrary;tileNote=null;if(!iconLib&&!iconLibLoading)return loadIconLib();return renderTiles()}
 if(ds.libraryClose!=null){iconLibFor=null;return renderTiles()}
 if(ds.libraryRetry!=null){iconLib=null;return loadIconLib()}
 if(ds.libraryPick!=null)return useLibraryIcon(ds.libraryKey,ds.libraryPick);
 if(ds.packFind!=null){if(tileBusy)return;packNote=null;if(iconLib){packPlanBuild();return renderTiles()}packFinding=true;iconLib=null;return loadIconLib()}
 if(ds.packCancel!=null){packPlan=null;packNote=null;return renderTiles()}
 if(ds.packApply!=null)return packPlanRun();
 if(ds.packCheck!=null){if(!iconLib&&!iconLibLoading)return loadIconLib();return renderTiles()}
 if(ds.packUpdate!=null){var ups=packUpdates();return picturesRun(ups,'Update '+ups.length+(ups.length===1?' icon':' icons')+' from the icon library',function(){})}
 if(ds.packReset!=null)return packReset();
 if(ds.lookNameSave!=null){var lv=document.querySelector('[data-look-name]'),nv=lv?lv.value.trim():'';if(!nv){tileNote='Give the tile a name, or use the original one.';return renderTiles()}return tileCall('Rename '+nv,{key:ds.lookNameSave,name:nv},'/plugins/launcher/api/name')}
 if(ds.lookNameReset!=null)return tileCall('Use the original name',{key:ds.lookNameReset,name:null},'/plugins/launcher/api/name');
 if(ds.launcherSwitch!=null){launcherSwitchAsk=ds.launcherSwitch;renderDock();var q=document.querySelector('[data-launcher-switch-confirm]');if(q)q.focus();return}
 if(ds.launcherSwitchCancel!=null){launcherSwitchAsk=null;homePick=null;renderDock();var lc=document.querySelector('.home-choice [aria-pressed="true"]');if(lc)lc.focus();return}
 if(ds.launcherSwitchConfirm!=null)return switchLauncher(launcherSwitchAsk);
 if(ds.quickCancel!=null||ds.quickConfirm!=null||ds.quickApp!=null||ds.appsRetry!=null)return $('quick').onclick(e);   // the Samsung Home switch of Home and sources
 if(ds.customCancel!=null){customConfirm=false;homePick=null;renderSettings();var sw=document.querySelector('.home-choice [aria-pressed="true"]');if(sw)sw.focus();return}
 if(ds.customConfirm!=null||ds.customChange!=null){var id=customChosen;if(!id)return;return setDock('enableCustom',ds.customChange!=null?'Change the custom launcher app':'Turn on the custom launcher',{appId:id})}
 if(ds.dockCancel!=null){homePick=null;renderDock();var s=document.querySelector('.home-choice [aria-pressed="true"]');if(s)s.focus();return}
 if(ds.dockConfirm!=null)return setDock('enable','Turn on the launcher');
 if(ds.dockRebuild!=null)return setDock('refresh','Rebuild the launcher app list');
 if(ds.dockResetRow!=null)return setDock('resetRow','Put Samsung’s Home row back in the launcher');
 if(ds.dockSlot!=null){
  var slot=ds.dockSlot;if(dockBusy||Date.now()<cardsTouchSkipClick)return;
  if(!cardsPick){cardsPick=slot;renderDock();return}
  if(cardsPick===slot){cardsPick=null;renderDock();return}
  return setCardDraft(cardsReorder(activeCardOrder(dockData||{}),cardsPick,slot));
 }
 if(ds.dockCardsCancel!=null){cardsDraft=null;cardsPick=null;renderDock();return}
 if(ds.dockCardsApply!=null){
  var next=activeCardOrder(dockData||{});
  if(!cardsDirty(dockData||{}))return;
  return setDock('cards','Apply Control center card order',{cards:next});
 }
 if(ds.dockClock!=null){if(dockBusy||(dockData||{}).clock===ds.dockClock)return;return setDock('clock',ds.dockClock==='12'?'Use the 12-hour clock':'Use the 24-hour clock',{clock:ds.dockClock})}
 if(ds.dockReload!=null)return loadDock();
};
(function(dockEl){
 if(!dockEl)return;
 function clearSlotMarks(){
  if(!dockEl.querySelectorAll)return;
  [].slice.call(dockEl.querySelectorAll('[data-dock-slot]')).forEach(function(n){if(n.classList){n.classList.remove('is-over');n.classList.remove('is-dragging');n.classList.remove('is-grabbed')}});
 }
 dockEl.ondragstart=function(e){
  var b=e.target&&e.target.closest?e.target.closest('[data-dock-slot]'):null;
  if(!b||dockBusy){if(e.preventDefault)e.preventDefault();return}
  cardsDrag=b.dataset.dockSlot;cardsPick=null;
  if(e.dataTransfer){e.dataTransfer.effectAllowed='move';try{e.dataTransfer.setData('text/plain',cardsDrag)}catch(err){}}
  if(b.classList)b.classList.add('is-dragging');
 };
 dockEl.ondragover=function(e){
  if(!cardsDrag)return;
  var b=e.target&&e.target.closest?e.target.closest('[data-dock-slot]'):null;
  if(!b)return;
  if(e.preventDefault)e.preventDefault();
  if(e.dataTransfer)e.dataTransfer.dropEffect='move';
  if(dockEl.querySelectorAll)[].slice.call(dockEl.querySelectorAll('[data-dock-slot].is-over')).forEach(function(n){if(n!==b&&n.classList)n.classList.remove('is-over')});
  if(b.dataset.dockSlot!==cardsDrag&&b.classList)b.classList.add('is-over');
 };
 dockEl.ondragleave=function(e){
  var b=e.target&&e.target.closest?e.target.closest('[data-dock-slot]'):null;
  if(b&&b.classList)b.classList.remove('is-over');
 };
 dockEl.ondrop=function(e){
  if(!cardsDrag)return;
  var b=e.target&&e.target.closest?e.target.closest('[data-dock-slot]'):null;
  var from=cardsDrag;cardsDrag=null;clearSlotMarks();
  if(!b)return;
  if(e.preventDefault)e.preventDefault();
  var to=b.dataset.dockSlot;
  if(to&&to!==from)setCardDraft(cardsReorder(activeCardOrder(dockData||{}),from,to));
 };
 dockEl.ondragend=function(){cardsDrag=null;clearSlotMarks()};
 dockEl.oncontextmenu=function(e){if(e.target&&e.target.closest&&e.target.closest('[data-dock-slot]')&&e.preventDefault)e.preventDefault()};
 function dockTouchClear(){
  if(!cardsTouch)return null;
  var st=cardsTouch;cardsTouch=null;clearTimeout(st.timer);
  if(st.el){if(st.el.classList)st.el.classList.remove('is-grabbed');if(st.el.style)st.el.style.transform=''}
  clearSlotMarks();
  return st;
 }
 function dockTouchStart(e){
  if(dockBusy||!e||!e.touches||e.touches.length!==1)return;
  var b=e.target&&e.target.closest?e.target.closest('[data-dock-slot]'):null;
  if(!b||b.disabled)return;
  dockTouchClear();
  var t=e.touches[0],from=b.dataset.dockSlot;
  var st={from:from,el:b,x:t.clientX,y:t.clientY,armed:false,over:null,timer:0};
  st.timer=setTimeout(function(){
   if(cardsTouch!==st)return;
   st.armed=true;cardsPick=null;
   if(b.classList)b.classList.add('is-grabbed');
   try{if(typeof navigator!=='undefined'&&navigator.vibrate)navigator.vibrate(15)}catch(err){}
  },260);
  cardsTouch=st;
 }
 function dockTouchMove(e){
  var st=cardsTouch;
  if(!st||!e||!e.touches||!e.touches.length)return;
  var t=e.touches[0],dx=t.clientX-st.x,dy=t.clientY-st.y;
  if(!st.armed){
   if(Math.abs(dx)>10||Math.abs(dy)>10)dockTouchClear();
   return;
  }
  if(e.preventDefault)e.preventDefault();
  if(st.el&&st.el.style)st.el.style.transform='translate('+Math.round(dx)+'px,'+Math.round(dy)+'px)';
  var hit=document.elementFromPoint?document.elementFromPoint(t.clientX,t.clientY):null;
  var b=hit&&hit.closest?hit.closest('[data-dock-slot]'):null;
  if(dockEl.querySelectorAll)[].slice.call(dockEl.querySelectorAll('[data-dock-slot].is-over')).forEach(function(n){if(n!==b&&n.classList)n.classList.remove('is-over')});
  if(b&&b.dataset.dockSlot!==st.from&&b.classList)b.classList.add('is-over');
  st.over=b&&b.dataset?b.dataset.dockSlot:null;
 }
 function dockTouchEnd(){
  var st=dockTouchClear();
  if(!st||!st.armed)return;
  cardsTouchSkipClick=Date.now()+400;
  if(st.over&&st.over!==st.from)setCardDraft(cardsReorder(activeCardOrder(dockData||{}),st.from,st.over));
  else renderDock();
 }
 function dockTouchCancel(){dockTouchClear()}
 if(dockEl.addEventListener){
  try{dockEl.addEventListener('touchstart',dockTouchStart,{passive:true});dockEl.addEventListener('touchmove',dockTouchMove,{passive:false})}
  catch(err){dockEl.addEventListener('touchstart',dockTouchStart,false);dockEl.addEventListener('touchmove',dockTouchMove,false)}
  dockEl.addEventListener('touchend',dockTouchEnd,false);dockEl.addEventListener('touchcancel',dockTouchCancel,false);
 }else{
  dockEl.ontouchstart=dockTouchStart;dockEl.ontouchmove=dockTouchMove;dockEl.ontouchend=dockTouchEnd;dockEl.ontouchcancel=dockTouchCancel;
 }
 dockEl.onkeydown=function(e){
  var b=e.target&&e.target.closest?e.target.closest('[data-dock-slot]'):null;
  if(!b)return;
  var slot=b.dataset.dockSlot;
  if(e.key==='Escape'&&cardsPick){cardsPick=null;renderDock();return}
  if(cardsPick===slot&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
   if(e.preventDefault)e.preventDefault();
   var cur=activeCardOrder(dockData||{}),idx=cur.indexOf(slot),step=e.key==='ArrowLeft'?-1:1;
   if(idx>=0&&idx+step>=0&&idx+step<cur.length){
    var next=cardsReorder(cur,slot,cur[idx+step]);
    var saved=dockCards(dockData||{});
    cardsDraft=next.join(',')===saved.join(',')?null:next;
    cardsPick=slot;
    renderDock();
   }
  }
 };
})($('dock'));
$('tuner').onchange=function(e){var x=e.target;if(!x.dataset)return;
 if(x.dataset.tunerSwitch==null)return;
 if(x.checked){x.checked=false;tunerConfirm=true;renderTuner();var c=document.querySelector('[data-tuner-confirm]');if(c)c.focus();return}
 return setTuner('disable','Turn off Vetro TV Tuner');
};
$('tuner').onclick=function(e){var b=e.target.closest?e.target.closest('button'):null;if(!b)return;var ds=b.dataset;
 if(ds.tunerCancel!=null){tunerConfirm=false;renderTuner();var s=document.querySelector('[data-tuner-switch]');if(s)s.focus();return}
 if(ds.tunerConfirm!=null)return setTuner('enable','Turn on Vetro TV Tuner');
 if(ds.tunerShow!=null)return setTuner('show','Show the tuner');
 if(ds.tunerReload!=null)return loadTuner();
};
$('uiTabs').onclick=function(e){var b=e.target.closest&&e.target.closest('[data-ui-tab]');if(b)showUiTab(b.dataset.uiTab)};
function uiClick(e){var b=e.target.closest?e.target.closest('button'):null;if(!b)return;var ds=b.dataset;
 if(ds.uiOpen!=null){showUiTab(ds.uiOpen);if(ds.dockOpen!=null)showDockTab(ds.dockOpen);focusTab($(ds.dockOpen!=null&&uiTab==='launcher'?'dtab-'+dockTab:'utab-'+uiTab));return}
 if(ds.uiRemote!=null)return switchPanel('remote');
 if(ds.osdCancel!=null){osdAsk=null;renderUi();return}
 if(ds.osdConfirm!=null)return osdToggle(ds.osdConfirm,true,true);
}
function uiChange(e){var x=e.target;if(!x.dataset)return;
 if(x.dataset.tvLanguage!=null)return setTvLanguage(x.value);
 if(x.dataset.osd!=null){var name=x.dataset.osd,on=!!x.checked;if(on)x.checked=false;return osdToggle(name,on)}
 if(x.dataset.osdEdge!=null)return Promise.resolve(setDock('volumeEdge',x.value==='hidden'?'Hide the Volume bar':'Move the Volume bar to the '+x.value,{edge:x.value}));
 if(x.dataset.uiOsd!=null){var n=x.dataset.uiOsd,o=!!x.checked;if(o)x.checked=false;return osdToggle(n,o)}
 if(x.dataset.uiTasks!=null)return setDock('cards',x.checked?'Turn on the Control center':'Turn off the Control center',{cards:x.checked?rememberedCards():[]});
 if(x.dataset.uiTuner!=null){if(x.checked){x.checked=false;tunerConfirm=true;showUiTab('tuner');renderTuner();var c=document.querySelector('[data-tuner-confirm]');if(c)c.focus();return}return setTuner('disable','Turn off Vetro TV Tuner')}
 if(x.dataset.uiLauncher!=null){
  if(!x.checked)return setDock('disable','Turn off the launcher');
  x.checked=false;showUiTab('launcher');showDockTab('settings');homePick='vetro';
  if(dockData&&uiLauncherMode(dockData)==='custom'){launcherSwitchAsk='vetro';renderDock();var q=document.querySelector('[data-launcher-switch-confirm]');if(q)q.focus();return}
  renderDock();var k=document.querySelector('[data-dock-confirm]');if(k)k.focus();return;
 }
}
$('uiOverview').onclick=uiClick;$('uiOverview').onchange=uiChange;$('osd').onclick=uiClick;$('osd').onchange=uiChange;
if(typeof window!=='undefined'&&window.addEventListener)window.addEventListener('resize',function(){clearTimeout(fitTimer);fitTimer=setTimeout(function(){if(currentPanel==='vetroui'&&uiTab==='launcher')fitPreview()},120)});
var updateState=null,updateIndex=null,updateBusy=false,updateArmed=false,updateWatch=null;
function updateText(m){var el=$('updateStatus');if(el&&el.textContent!==m)el.textContent=m}
function updateButtons(){
 var s=updateState||{};
 $('checkUpdate').disabled=updateBusy||!s.configured;
 $('rollbackUpdate').hidden=!s.canRollBack;
 $('rollbackUpdate').disabled=updateBusy&&!updateWatch;
 $('applyUpdate').disabled=updateBusy;
}
function showUpdateVersion(s){
 updateState=s;
 $('updateVersion').textContent=(s.pending?'Running: Vetro ':'Installed: Vetro ')+s.version+(s.configured?'':' · updates are installed with Apps2Samsung');
 updateButtons();
}
function rollbackText(version){return 'Vetro went back to '+version+'.'}
function loadUpdate(){return api('/update').then(function(s){
 if(s.pending)return waitForVersion(s.pending.to,0,s);
 showUpdateVersion(s);
 if(s.last&&s.last.state==='rolled-back'&&s.last.to===s.version)updateText(rollbackText(s.version));
}).catch(function(e){$('updateVersion').textContent='Update information unavailable.';updateText(e.message+'. Reload this page to try again.')})}
function updateFetch(url,kind){return fetch(url,{cache:'no-store'}).then(function(r){if(!r.ok)throw Error(r.status===404&&kind==='update list'?'No update has been published yet.':'GitHub answered '+r.status+' for the '+kind);return kind==='update list'?r.json():r.text()})}
var updateAvail=null,AUTO_KEY='vetro.autoUpdateCheck',AUTO_EVERY=6*3600000;
function showUpdateIndex(ix,quiet){if(!ix||!SHA256_RE.test(ix.sha256||'')||!UPDATE_FILE_RE.test(ix.file||''))throw Error('Unexpected update list');updateIndex=ix;updateAvail=null;updateArmed=false;$('applyUpdate').hidden=true;if(!verNewer(ix.version,updateState.version)){if(!quiet)updateText('Vetro '+updateState.version+' is the latest version.');return}if(ix.shell>updateState.shell){updateAvail='reinstall';updateText('Vetro '+ix.version+' changes the package itself. Install it again with Apps2Samsung.');return}updateAvail='apply';updateText('Vetro '+ix.version+' is available.');$('applyUpdate').textContent='Update to '+ix.version;$('applyUpdate').hidden=false}
function setNoticeDot(tab,text){var b=document.querySelector('[data-tab="'+tab+'"]');if(!b)return;var d=b.querySelector('.notice-dot');if(!text){if(d)d.remove();return}if(!d){d=document.createElement('span');d.className='notice-dot';d.setAttribute('role','img');b.appendChild(d)}d.title=text;d.setAttribute('aria-label',text)}
function noticeDots(){var n=((pluginData||{}).plugins||[]).filter(function(p){return pluginUpdate(p)}).length;setNoticeDot('quick',updateAvail?(updateAvail==='apply'?'A Vetro update is available':'A new Vetro version needs a reinstall'):'');setNoticeDot('plugins',n?(n===1?'A Shard update is available':n+' Shard updates are available'):'')}
function autoCheckOn(){try{return localStorage.getItem(AUTO_KEY)==='1'}catch(e){return false}}
function autoNotices(){if(!autoCheckOn())return;if(updateState&&updateState.configured&&!updateBusy&&!updateArmed)updateFetch(updateState.source+'update-index.json','update list').then(function(ix){if(!updateBusy&&!updateArmed){showUpdateIndex(ix,true);noticeDots()}}).catch(function(){});if(registryUrl()&&!registryLoading){registryChecked=true;loadRegistry().then(function(){if(registryError)registryChecked=false})}}
$('autoUpdateCheck').checked=autoCheckOn();
$('autoUpdateCheck').onchange=function(){var on=this.checked,note=$('autoUpdateNote');try{localStorage.setItem(AUTO_KEY,on?'1':'0')}catch(e){this.checked=false;note.textContent='This browser does not allow saving the setting.';return}note.textContent=on?'On for this browser. Looking now…':'Off. Check for update contacts GitHub.';if(on)autoNotices()};
$('checkUpdate').onclick=function(){updateBusy=true;updateArmed=false;$('applyUpdate').hidden=true;updateButtons();updateText('Asking GitHub…');updateFetch(updateState.source+'update-index.json','update list').then(function(ix){showUpdateIndex(ix,false);noticeDots()}).catch(function(e){updateText('Could not check: '+e.message)}).finally(function(){updateBusy=false;updateButtons()})};
// A running service can still be rolled back. Only the updater records confirmation.
function waitForVersion(v,tries,initial){
 // Leave a minute after the four-minute watchdog for the previous service to return.
 var watch={deadline:Date.now()+300000};
 updateWatch=watch;
 updateBusy=true;
 updateButtons();
 function stop(message){
  updateWatch=null;updateBusy=false;updateButtons();updateText(message);
 }
 function retry(){
  if(updateWatch!==watch)return;
  if(++tries>100||Date.now()>=watch.deadline){stop('Vetro could not confirm the update. Reload this page to check which version is running.');return}
  setTimeout(poll,3000);
 }
 function read(s){
  if(updateWatch!==watch)return;
  if(!s||!s.version){retry();return}
  showUpdateVersion(s);
  var last=s.last;
  if(!s.pending&&last&&last.to===s.version){
   if(last.state==='updated'&&s.version===v){
    updateWatch=null;updateButtons();updateText('Updated to Vetro '+v+'.');
    setTimeout(function(){location.reload()},1500);return;
   }
   if(last.state==='rolled-back'&&last.from===v){stop(rollbackText(s.version));return}
  }
  if(s.pendingExpired){stop('Vetro could not confirm the update. Check the running version before trying again.');return}
  if(s.pending||s.version===v)updateText('Waiting for confirmation of Vetro '+v+'…');
  retry();
 }
 function poll(){if(updateWatch===watch)api('/update').then(read,retry)}
 if(initial)read(initial);else poll();
}
$('applyUpdate').onclick=function(){var ix=updateIndex;if(!ix||updateAvail!=='apply')return;if(!updateArmed){updateArmed=true;this.textContent='Confirm: update to '+ix.version+' and restart Vetro';return}updateArmed=false;updateBusy=true;$('applyUpdate').hidden=true;updateButtons();updateText('Downloading the update…');updateFetch(updateState.source+ix.file,'update').then(function(text){updateText('Sending it to the TV…');return fetch('/update/apply',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'text/plain','x-vetro-sha256':ix.sha256},body:text})}).then(function(r){return r.json().then(function(d){if(!r.ok||!d.ok)throw Error(d.error||'The TV refused the update');return d})}).then(function(){updateText('Updating… Vetro restarts in a few seconds.');waitForVersion(ix.version,0)}).catch(function(e){updateBusy=false;updateButtons();updateText('Update failed: '+e.message)})};
$('rollbackUpdate').onclick=function(){
 // Ignore late poll responses once a manual restore takes over.
 var interrupted=updateWatch&&updateState.pending;
 updateWatch=null;updateBusy=true;updateButtons();updateText('Putting the previous version back…');
 api('/update/rollback',{}).then(function(d){
  updateText('Restarting with Vetro '+d.to+'…');setTimeout(function(){location.reload()},15000);
 }).catch(function(e){
  updateBusy=false;updateButtons();
  if(interrupted){waitForVersion(interrupted.to,0,updateState);say(e.message)}
  else updateText(e.message);
 });
};
// The live countdown is not drawn while the page is hidden; it is right again as soon as the page shows.
document.addEventListener('visibilitychange',function(){if(!document.hidden)liveStatus()});
// The shortcut list is read when the Remapper or Home Assistant opens (both read it again there), not at start.
// Listening ends after LIVE_MS even in a hidden tab (a forgotten tab is how it stays on); a stop that fails is tried again LIVE_MS later.
function listenExpired(){if(!inputListening||!(listenSince>0)||Date.now()-listenSince<LIVE_MS||uiOperationBusy.rules)return;listenSince=Date.now();return Promise.resolve($('observe').onclick()).then(function(ok){if(ok)say('Listening stopped after 2 minutes. Start it again to capture another key.')})}
if(typeof window!=='undefined'&&window.addEventListener)window.addEventListener('pagehide',function(){if(!inputListening)return;try{fetch('/input',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(listenStopBody()),keepalive:true}).catch(function(){})}catch(e){}});
var bootUpdate=loadUpdate();loadApps();liveStatus();loadQuick();Promise.all([bootUpdate,loadPlugins()]).then(autoNotices);setInterval(autoNotices,AUTO_EVERY);setInterval(function(){listenExpired();if(currentPanel==='remote'&&inputListening&&!document.hidden)pollInput()},1500);setInterval(function(){if(liveUntil){if(Date.now()>=liveUntil)liveUntil=0;if(!document.hidden)liveStatus();}if(currentPanel==='dashboard'||currentPanel==='processes'||currentPanel==='apps')pollMonitor()},1000);
</script></body></html>`;};
