import { crc32 } from 'node:zlib';

// A small ZIP writer for already-validated, bounded regular files, using the
// store method. The installer accepts the same conventional UTF-8 ZIP format.
export function pluginZip(files){
  const body=[],directory=[];
  let offset=0, directorySize=0;
  for(const [name,data] of files){
    const utf8=Buffer.from(name), crc=crc32(data), size=data.length, len=utf8.length;
    const head=Buffer.alloc(30), central=Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50);head.writeUInt16LE(20,4);head.writeUInt16LE(0x800,6);
    head.writeUInt16LE(0x21,12); // 1980-01-01 UTC-style DOS date, deterministic.
    head.writeUInt32LE(crc,14);head.writeUInt32LE(size,18);head.writeUInt32LE(size,22);head.writeUInt16LE(len,26);
    central.writeUInt32LE(0x02014b50);central.writeUInt16LE(0x314,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0x800,8);
    central.writeUInt16LE(0x21,14);central.writeUInt32LE(crc,16);central.writeUInt32LE(size,20);central.writeUInt32LE(size,24);
    central.writeUInt16LE(len,28);central.writeUInt32LE((0o100644<<16)>>>0,38);central.writeUInt32LE(offset,42);
    body.push(head,utf8,data);directory.push(central,utf8);
    offset+=head.length+len+size;directorySize+=central.length+len;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(directorySize,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...body,...directory,end],offset+directorySize+end.length);
}
