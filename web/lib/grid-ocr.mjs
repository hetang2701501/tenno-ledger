// 六列仓库模式：只处理用户选中的截图。按原图宽度标定卡片，忽略底部不完整行。
// 参考布局：1895x955 窗口，顶部标题栏 23px。全屏 16:9 无标题栏。
export async function gridImage(file) {
  const bitmap=await createImageBitmap(file);
  try {
    const scale=bitmap.width/1895;
    const bar=Math.abs(bitmap.height/scale-955)<8 ? 23 : 0;
    const rows=Math.min(5,Math.floor((bitmap.height/scale-bar-354)/197.5)+1);
    if (rows<1 || scale<0.5 || bitmap.width>8192 || bitmap.width*bitmap.height>16777216) throw Error('请用完整横向仓库截图，或切回普通识别');
    const canvas=document.createElement('canvas');
    canvas.width=820;canvas.height=rows*6*212;
    const tile=document.createElement('canvas');tile.width=169;tile.height=47;
    const a=tile.getContext('2d',{willReadFrequently:true}),b=canvas.getContext('2d');
    b.fillStyle='#fff';b.fillRect(0,0,canvas.width,canvas.height);
    for(let i=0;i<rows*6;i++) {
      const x=(85+217*(i%6))*scale, y=Math.round((307+bar+197.5*Math.floor(i/6))*scale);
      a.drawImage(bitmap,x,y,169*scale,47*scale,0,0,169,47);
      const pixels=a.getImageData(0,0,169,47), data=pixels.data;
      for(let j=0;j<data.length;j+=4){
        const lo=Math.min(data[j],data[j+1],data[j+2]),hi=Math.max(data[j],data[j+1],data[j+2]);
        data[j]=data[j+1]=data[j+2]=lo>120 && hi-lo<40 ? 0 : 255;
        data[j+3]=255;
      }
      a.putImageData(pixels,0,0);b.drawImage(tile,50,i*212,676,188);
    }
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob)throw Error('分格失败');
    return {blob,slots:rows*6};
  } finally {bitmap.close()}
}
export function gridRows(lines,slots){
  const groups=Array.from({length:slots},()=>[]);
  for(const line of lines){const k=Math.floor((line.y+line.h/2)/212);groups[k]?.push(line)}
  return groups.map(g=>({text:g.sort((a,b)=>a.y-b.y||a.x-b.x).map(l=>l.text).join(' ').trim(),grid:true})).filter(l=>l.text);
}
