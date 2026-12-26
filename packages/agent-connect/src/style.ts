export const css = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#212121);--ink:light-dark(#1f1f1f,#ececec);--soft:light-dark(#666,#aaa);--line:light-dark(#e3e3e3,#3d3d3d);--panel:light-dark(#f6f6f6,#2b2b2b);--warn:light-dark(#b3261e,#ff9d94)}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
nav{display:flex;justify-content:space-between;padding:12px 20px;border-bottom:1px solid var(--line)}
nav a{color:inherit;font-weight:600;text-decoration:none}
main{max-width:760px;margin:0 auto;padding:24px 20px 80px}
h1{font-size:26px;line-height:1.3;margin:0 0 16px}h2{font-size:18px;margin:32px 0 10px}h3{font-size:14px;margin:16px 0 4px;color:var(--soft)}
p{margin:0 0 12px}small,.where,.tool p,.row span{color:var(--soft);font-size:14px}
code,pre{font:13px/1.55 ui-monospace,Menlo,monospace}code{background:var(--panel);padding:1px 5px;border-radius:4px}
pre{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px;margin:0;white-space:pre-wrap;max-height:50vh;overflow:auto}
.row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;padding:12px 0;border-top:1px solid var(--line);color:inherit;text-decoration:none}
div.row{flex-wrap:nowrap;align-items:center}.row form{margin:0;flex:none}
.wait{border:2px solid var(--warn);border-radius:12px;padding:4px 16px 8px}.wait h2{margin:10px 0}
form label{display:block;margin:0 0 14px;font-weight:600}form small{display:block;font-weight:400}
label.in{display:flex;gap:8px;align-items:center;font-weight:400;min-height:32px;margin:0 0 6px}
input:not([type=radio]):not([type=checkbox]),select{display:block;width:100%;min-height:44px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:inherit;font:inherit;font-weight:400}
fieldset{border:0;padding:0;margin:0 0 14px}legend{font-weight:600;padding:0}details{margin:0 0 14px}summary{cursor:pointer;min-height:32px}
button,.button{display:inline-block;min-height:44px;padding:9px 18px;border:1px solid var(--ink);border-radius:22px;background:var(--ink);color:var(--bg);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
button.plain,.bar .button{background:none;color:inherit;border-color:var(--line)}
:focus-visible{outline:2px solid #4c8bf5;outline-offset:2px}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}.note{background:var(--panel);border-radius:8px;padding:10px 14px}.error{color:var(--warn)}
.tool{display:grid;grid-template-columns:minmax(0,1fr) 170px;gap:16px;padding:14px 0;border-top:1px solid var(--line);align-items:start}.tool p{margin:4px 0 0}
mark{background:none;color:var(--warn);font-size:13px;font-weight:600}
dl{display:grid;grid-template-columns:72px minmax(0,1fr);gap:10px 12px;margin:0}dt{color:var(--soft)}dd{margin:0}
.answer{display:flex;gap:10px;margin:24px 0 12px}.answer button{flex:1}.danger{margin-top:48px}
.log>div{display:grid;gap:2px;padding:12px 0;border-top:1px solid var(--line)}.log code{justify-self:start}
@media(max-width:560px){.tool{grid-template-columns:minmax(0,1fr);gap:8px}}
`
