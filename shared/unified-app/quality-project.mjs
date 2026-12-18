const keys = ['up', 'down', 'ok'];
const maxRows = 16;
const check = (ok, message) => { if (!ok) throw Error(message); };

export function qualityProject(rows) {
  check(Array.isArray(rows) && rows.length >= 2 && rows.length <= maxRows, 'Use 2–16 state rows.');
  rows.forEach((row, i) => {
    const where = 'state ' + i + ': ';
    check(Array.isArray(row) && row.length === 5, where + 'use [title,value,up,down,ok].');
    check(typeof row[0] === 'string' && /^[A-Za-z0-9 .!:/+-]{1,20}$/.test(row[0].trim()) && row[0] === row[0].trim(),
      where + 'use 1–20 supported ASCII title characters with no outer spaces.');
    check(typeof row[1] === 'string' && /^[0-9/:+-]{1,5}$/.test(row[1]), where + 'use a 1–5 character numeric value.');
    row.slice(2).forEach((target, k) => check(Number.isInteger(target) && target >= 0 && target < rows.length,
      where + keys[k] + ' must index an existing state.'));
    check(row.slice(2).some(target => target !== i), where + 'all keys are no-ops.');
  });
  const seen = (start) => {
    const reached = new Set([start]);
    for (const i of reached) for (const target of rows[i].slice(2)) reached.add(target);
    return reached;
  };
  check(seen(0).size === rows.length, 'A state is unreachable from state 0.');
  rows.forEach((_, i) => check(seen(i).has(0), 'state ' + i + ': add a key route back to state 0.'));
  return rows;
}

export function resolveNamedRows(input, ids) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Return a JSON object keyed by the named states.');
  check(Object.keys(input).length === ids.length, 'Return exactly these states: ' + ids.join(', '));
  return qualityProject(ids.map(id => {
    const row = Object.hasOwn(input, id) && input[id];
    check(Array.isArray(row) && row.length === 5, id + ': use [title,value,up,down,ok].');
    return [...row.slice(0, 2), ...row.slice(2).map((target, i) => {
      const index = ids.indexOf(target);
      check(index >= 0, id + '.' + keys[i] + ': name a state from ' + ids.join(', '));
      return index;
    })];
  }));
}

export function resolveRoomGrid(input, rows, rooms) {
  check(Array.isArray(input) && input.length === 3 && input.every(row => typeof row === 'string' && /^[#A-Z]{4}$/.test(row)),
    'Room grid: use 3 strings of length 4, with # for walls and one letter per state.');
  const cells = input.join('');
  check(rooms.length === rows.length && new Set(rooms).size === rooms.length
    && rooms.every(room => /^[A-Z]$/.test(room) && cells.split(room).length === 2)
    && [...cells].every(cell => cell === '#' || rooms.includes(cell)),
    'Room grid: include each room letter exactly once and fill unused cells with #.');
  const positions = rooms.map(room => cells.indexOf(room));
  const treasure = positions.at(-1);
  const distance = (a, b) => Math.abs((a >> 2) - (b >> 2)) + Math.abs((a & 3) - (b & 3));
  check(rows.every(([title]) => title === rows[0][0]), 'Room grid: keep the same place title for every state on this map.');
  for (const [from, row] of rows.entries()) for (const [key, to] of row.slice(2).entries()) {
    if (to === from || from === rooms.length - 1) continue;
    const a = positions[from], b = positions[to];
    check(distance(a, b) === 1,
      'Room grid: ' + rooms[from] + ' and ' + rooms[to] + ' must share an edge.');
    if (key < 2) check(b - a === (key === 0 ? -4 : 4),
      'Room grid: ' + keys[key] + ' from ' + rooms[from] + ' must move one cell ' + keys[key] + '.');
  }
  for (const [i, player] of positions.entries()) {
    if (player === treasure) {
      check(rows[i][4] === 0 && rows[i][2] === i && rows[i][3] === i, 'Room grid: only OK restarts after finding treasure.');
    } else {
      check(rows[i][4] === (distance(player, treasure) === 1 ? rooms.length - 1 : i),
        'Room grid: OK must open adjacent treasure, and do nothing otherwise.');
      check(rows[i].slice(2, 4).every(to => positions[to] !== treasure), 'Room grid: use OK, not a movement key, to open treasure.');
    }
  }
  return positions.map((player, i) => ['grid', cells, player, positions.at(-1), i === rooms.length - 1,
    i === rooms.length - 1 ? 'Treasure found' : 'Find the treasure',
    rows[i][4] === i ? '' : i === rooms.length - 1 ? 'restart' : 'chest']);
}

export function checkQualityViews(rows, views) {
  const icons = ['clock', 'drop', 'play', 'check', 'next', 'back', 'plus', 'gauge'];
  check(Array.isArray(views) && views.length === rows.length, 'Provide one semantic view per state.');
  views.forEach((v, i) => {
    check(Array.isArray(v), 'state ' + i + ': expected a semantic view tuple.');
    if (v[0] === 'grid' && typeof v[4] === 'boolean') {
      const [, cells, player, treasure, won, note, action] = v;
      check(v.length === 7 && typeof cells === 'string' && /^[#A-Z]{12}$/.test(cells)
        && [player, treasure].every(cell => Number.isInteger(cell) && cell >= 0 && cell < 12 && cells[cell] !== '#')
        && typeof won === 'boolean' && won === (player === treasure)
        && typeof note === 'string' && /^[A-Za-z0-9 ]{1,20}$/.test(note)
        && action === (rows[i][4] === i ? '' : won ? 'restart' : 'chest'),
      'state ' + i + ': invalid room view.');
      return;
    }
    const [label, unit, amount, max, icon, note, action] = v;
    const text = /^[A-Za-z0-9 %.-]{0,20}$/;
    check(v.length === 7 && typeof label === 'string' && label.trim() && text.test(label)
      && typeof unit === 'string' && unit.length <= 4 && text.test(unit)
      && typeof note === 'string' && text.test(note), 'state ' + i + ': provide a short metric label, optional unit and optional status.');
    check(Number.isInteger(amount) && Number.isInteger(max) && amount >= 0 && amount <= max && max <= 999,
      'state ' + i + ': gauge must satisfy 0 ≤ amount ≤ max ≤ 999.');
    check(icons.includes(icon) && (action === '' || icons.includes(action)), 'state ' + i + ': use an SDK pictogram.');
    check((rows[i][4] !== i) === Boolean(action), 'state ' + i + ': show an OK pictogram only for an active OK action.');
  });
  return views;
}

export function legacyQualitySource(rows, views, iconSource) {
  return iconSource + `\nvar rows=${JSON.stringify(qualityProject(rows))},views=${JSON.stringify(checkQualityViews(rows, views))},state=0;
function on_start(){
 var r=rows[state],v=views[state];
 var room=v[0]==='grid'&&typeof v[4]==='boolean';
 ui.clear(15);n4Icon(room?(v[4]?'check':'play'):v[4],24,11,0,2);ui.font('sans');ui.text(66,17,r[0],1,0);
 ui.rect(24,52,352,2,0);
 if(room){
  for(var i=0;i<12;i++){
   var x=97+(i%4)*52,y=64+Math.floor(i/4)*52;
   ui.rbox(x,y,50,50,0,0,1);
   if(v[1].charAt(i)==='#')ui.rect(x+3,y+3,44,44,4);
   if(i===v[3]&&!v[4])n4Icon('chest',x+9,y+9,0,2);
   if(i===v[2]){ui.circle(x+25,y+15,6,0);ui.rbox(x+15,y+23,20,15,5,0,5);}
  }
  ui.text(24,230,v[5],1,0);
 }else{
 ui.rect(24,75,352,150,0);ui.rect(26,77,348,146,15);
 ui.text(43,91,v[0],1,0);
 ui.font('display_lg');var value=v[3]?r[1]:v[5];var end=43+ui.measure(value,1);ui.text(43,115,value,1,0);
 ui.font('sans');if(v[1])ui.text(end+10,145,v[1],1,0);
 if(v[3]){ui.rect(43,180,210,12,0);ui.rect(45,182,206,8,15);
 var fill=Math.floor(206*v[2]/v[3]);if(fill)ui.rect(45,182,fill,8,0);}
 if(v[3]&&v[5])ui.text(43,198,v[5],1,0);
 }
 ui.rect(24,257,352,1,0);
 if(r[2]!==state)n4Icon('up',24,262,0,2);
 if(r[3]!==state)n4Icon('down',81,262,0,2);
 if(r[4]!==state)n4Icon(v[6],344,262,0,2);
 ui.present();
}
function on_key(k){
 var next=rows[state][k==='up'?2:k==='down'?3:k==='ok'?4:0];
 if(typeof next==='number'&&next!==state){state=next;on_start();}
}
function on_playtest_state(){return JSON.stringify({state:state});}
`;
}

export function nextQualityData(rows, views, font, iconPaths) {
  qualityProject(rows);
  checkQualityViews(rows, views);
  const glyphs = new DataView(font.buffer, font.byteOffset, font.byteLength);
  check(new TextDecoder().decode(font.subarray(0, 4)) === 'N4AF', 'Expected the NOTE4 AA font pack.');
  function readFace(id, bits, w, h, characters, name) {
    const face = Array.from({length: glyphs.getUint16(6, true)}, (_, i) => 16 + 24*i).find(i => font[i] === id);
    check(face !== undefined && font[face+1] === bits && font[face+2] === w && font[face+3] === h,
      'Expected the ' + h + 'px AA font face.');
    const count = glyphs.getUint32(face+8,true), codes = glyphs.getUint32(face+12,true);
    const adv = glyphs.getUint32(face+16,true), bitmap = glyphs.getUint32(face+20,true);
    const ascii = new Map(Array.from({length: count}, (_, i) => [glyphs.getUint16(codes+2*i,true),i]));
    const stride = w*h*bits/8;
    const indices = Array.from({length: 95}, (_, i) => {
      const ch = String.fromCharCode(i + 32);
      return characters.has(ch) ? ascii.get(i + 32) : undefined;
    });
    for (const ch of characters) check(indices[ch.charCodeAt(0)-32] !== undefined
      && font[adv+indices[ch.charCodeAt(0)-32]] > 0, 'Missing proportional glyph: ' + ch);
    return 'static const unsigned char ' + name + '_advance[] = {' +
      indices.map(i => i === undefined ? 0 : font[adv+i]).join(',') + '};\n' +
      'static const unsigned char ' + name + '_font[][' + stride + '] = {' +
      indices.map(i => '{' + (i === undefined ? '0' : [...font.subarray(bitmap+i*stride,bitmap+(i+1)*stride)]) + '}').join(',\n') + '};\n';
  }
  const data = rows.map(([title, value, up, down, ok], i) => {
    const destinations = '{' + [up, down, ok].join(',') + '}';
    if (views[i][0] === 'grid' && typeof views[i][4] === 'boolean') {
      const [, cells, player, treasure, won, note, action] = views[i];
      return '{' + [title, '', '', '', note, cells].map(JSON.stringify).concat(
        [0, 0, iconPaths.ids.indexOf(won ? 'check' : 'play'), iconPaths.ids.indexOf(action),
          player, treasure, destinations]).join(',') + '}';
    }
    const [label, unit, amount, max, icon, note, action] = views[i];
    return '{' + [title, value, label, unit, note, ''].map(JSON.stringify).concat(
      [amount, max, iconPaths.ids.indexOf(icon), iconPaths.ids.indexOf(action), 0, 0, destinations]).join(',') + '}';
  }).join(',\n');
  const sans = new Set(rows.flatMap((row,i) => [...row[0]+views[i][5]+
    (views[i][0] === 'grid' && typeof views[i][4] === 'boolean' ? '' : views[i][0]+views[i][1])]));
  const numerals = new Set(rows.flatMap((row,i) => typeof views[i][4] !== 'boolean' && views[i][3] ? [...row[1]] : []));
  return 'static const Row rows[] = {\n' + data + '\n};\n' +
    readFace(1, 2, 20, 20, sans, 'sans') + readFace(4, 4, 34, 48, numerals, 'display') +
    'static const Segment icons[][' + (1 + Math.max(...iconPaths.paths.map(lines => lines.length))) + '] = {' +
      iconPaths.paths.map(lines => '{' + lines.map(line => '{' + line.join(',') + '}').join(',') + ',{-1,0,0,0}}').join(',') + '};\n';
}
