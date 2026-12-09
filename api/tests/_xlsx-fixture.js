'use strict';
// Mutation OOXML pour tests seulement ; ZIP stocké et CRC réels.
const z=require('node:zlib');
function modifier(buffer,fn){
 const files=new Map();let p=0;
 while(buffer.readUInt32LE(p)===0x04034b50){const method=buffer.readUInt16LE(p+8),n=buffer.readUInt16LE(p+26),extra=buffer.readUInt16LE(p+28),size=buffer.readUInt32LE(p+18),start=p+30+n+extra,name=buffer.toString('utf8',p+30,p+30+n);files.set(name,(method===8?z.inflateRawSync(buffer.subarray(start,start+size)):buffer.subarray(start,start+size)).toString('utf8'));p=start+size;}
 fn(files);const local=[],central=[];let offset=0;
 for(const [name,text] of files){const n=Buffer.from(name),b=Buffer.from(text),crc=z.crc32(b),h=Buffer.alloc(30),c=Buffer.alloc(46);h.writeUInt32LE(0x04034b50);h.writeUInt32LE(crc,14);h.writeUInt32LE(b.length,18);h.writeUInt32LE(b.length,22);h.writeUInt16LE(n.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);local.push(h,n,b);central.push(c,n);offset+=30+n.length+b.length;}
 const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.size,8);end.writeUInt16LE(files.size,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,cd,end]);
}
module.exports={modifier};
