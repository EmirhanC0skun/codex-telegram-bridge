/** Split a Markdown row without treating escaped or inline-code pipes as columns. */
function tableCells(line:string):string[]|undefined {
 const cells:string[]=[];
 let cell='',codeTicks=0,hadPipe=false;
 for(let i=0;i<line.length;i++) {
  const char=line[i]!;
  if(char==='\\'&&i+1<line.length) {cell+=char+line[++i]!;continue;}
  if(char==='`') {
   let count=1;
   while(line[i+count]==='`') count++;
   if(codeTicks===0) codeTicks=count;
   else if(codeTicks===count) codeTicks=0;
   cell+='`'.repeat(count);i+=count-1;continue;
  }
  if(char==='|'&&codeTicks===0) {cells.push(cell.trim());cell='';hadPipe=true;}
  else cell+=char;
 }
 if(!hadPipe) return undefined;
 cells.push(cell.trim());
 if(line.trimStart().startsWith('|')) cells.shift();
 if(line.trimEnd().endsWith('|')&&cells.at(-1)==='') cells.pop();
 return cells.length>=2?cells:undefined;
}

/** Presentation only: pass masked text here; keep the original answer for file delivery. */
export function renderTelegramText(text:string):string {
 // Retain each line ending so all untouched text (including fences) stays byte-for-byte intact.
 const lines=text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)??[];
 if(lines.at(-1)==='') lines.pop();
 const content=(line:string)=>line.replace(/(?:\r\n|\n|\r)$/,'');
 const ending=(line:string)=>line.match(/(?:\r\n|\n|\r)$/)?.[0]??'';
 const result:string[]=[];
 let fence:{marker:string;length:number}|undefined;
 for(let i=0;i<lines.length;i++) {
  const raw=lines[i]!,line=content(raw);
  const marker=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if(fence) {
   result.push(raw);
   if(marker&&marker[1]![0]===fence.marker&&marker[1]!.length>=fence.length&&marker[2]!.trim()==='') fence=undefined;
   continue;
  }
  if(marker) {fence={marker:marker[1]![0]!,length:marker[1]!.length};result.push(raw);continue;}
  const headers=tableCells(line);
  const separator=lines[i+1]===undefined?undefined:tableCells(content(lines[i+1]!));
  if(!headers||!separator||headers.length!==separator.length||!separator.every(cell=>/^:?-{3,}:?$/.test(cell))) {
   result.push(raw);continue;
  }
  const rows:string[][]=[];
  let end=i+2,valid=true;
  while(end<lines.length) {
   const row=tableCells(content(lines[end]!));
   if(!row) break;
   if(row.length!==headers.length) valid=false;
   rows.push(row);end++;
  }
  if(!valid||rows.length===0) {result.push(raw);continue;}
  const newline=ending(raw)||'\n';
  result.push(rows.map(row=>row.map((cell,index)=>`${headers[index]}: ${cell}`).join(newline)).join(newline+newline)+ending(lines[end-1]!));
  i=end-1;
 }
 return result.join('');
}
