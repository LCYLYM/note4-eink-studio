const water = [
  ['Water', '0/8', 0, 0, 1], ['Water', '1/8', 0, 1, 2], ['Water', '2/8', 1, 2, 3],
  ['Water', '3/8', 2, 3, 4], ['Water', '4/8', 3, 4, 5], ['Water', '5/8', 4, 5, 6],
  ['Water', '6/8', 5, 6, 7], ['Water', '7/8', 6, 7, 8], ['Water', '8/8', 7, 8, 8],
];
const game = [
  ['Room A', '1', 0, 1, 0], ['Room B', '2', 0, 2, 3], ['Room C', '3', 1, 2, 2],
  ['Treasure', '3', 3, 3, 0],
];
const cockpit = [
  ['Overview', '84', 3, 1, 1], ['Power', '84', 0, 2, 0],
  ['Network', '1', 1, 3, 0], ['Storage', '32', 2, 0, 0],
];
export const fixtures = {
  water: {rows: water, brief: 'Title every row Water. Counter 0 through 8 (include /8 in each value). OK adds one, Up undoes one, Down does nothing. Cap the count at both ends.'},
  game: {rows: game, brief: 'Titles in order: Room A, Room B, Room C, Treasure. Values: 1, 2, 3, 3. Up/Down move among A/B/C only, without wrap. OK on B opens Treasure; on Treasure it returns to A; on A or C it does nothing. Up/Down do nothing on Treasure.'},
  cockpit: {rows: cockpit, brief: 'Pages Overview, Power, Network, Storage in that order with values 84, 84, 1, 32. Up/Down go to prior/next with wrap. OK on Overview opens Power; OK elsewhere returns to Overview.'},
};
