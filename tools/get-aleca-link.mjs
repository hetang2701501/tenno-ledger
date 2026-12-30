const r = await fetch('https://www.overwolf.com/app/Alejandro_Cabrerizo-AlecaFrame', { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
const s = await r.text();
const links = [...s.matchAll(/https:\/\/download\.overwolf\.com[^"'<> ]+/g)].map(m => m[0]);
console.log(links.slice(0, 3));
