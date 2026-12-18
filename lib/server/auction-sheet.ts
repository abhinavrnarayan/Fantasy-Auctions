/**
 * The members' player list (Excel), for reading only.
 * "Players": player names and IDs, and who bought each one (Sold To, Sold Price).
 * "Teams": team names and short codes. "Team Members": who each team has.
 * The admin's import and export use another file: room-excel.ts.
 * Photos, prices and stats are in the superadmin's export (pool-workbook.ts).
 */
import * as XLSX from "xlsx";

const PLAYER_ID = "Player ID";
const SOLD_TO = "Sold To";
const SOLD_PRICE = "Sold Price (Rs.L)";

export interface SheetLot {
  name: string;
  catalog_player_id: string | null;
  status: string;
  current_team_id: string | null;
  sold_price: number | null;
}

const lakhs = (rupees: number | null | undefined) => (rupees == null ? "" : Math.round(rupees / 1_000) / 100);

export function buildAuctionSheet(
  lots: SheetLot[],
  teams: Array<{ id: string; name: string; short_code: string }>,
  /** Pool player → universal player ID. */
  uids: Map<string, string>,
): Buffer {
  const teamName = new Map(teams.map((t) => [t.id, t.name]));
  const players = lots.map((lot, i) => {
    const id = (lot.catalog_player_id && uids.get(lot.catalog_player_id)) || "";
    const sold = lot.status === "SOLD" && lot.current_team_id ? teamName.get(lot.current_team_id) : undefined;
    return [i + 1, lot.name, id, sold ?? "", sold ? lakhs(lot.sold_price) : ""] as const;
  });
  const members = teams.flatMap((team) =>
    players.filter((p) => p[3] === team.name).map(([, name, id, , price]) => [team.name, name, id, price]),
  );
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ["#", "Player", PLAYER_ID, SOLD_TO, SOLD_PRICE],
      ...players.map((p) => [...p]),
    ]),
    "Players",
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([["Team", "Short Code"], ...teams.map((t) => [t.name, t.short_code])]),
    "Teams",
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Team", "Player", PLAYER_ID, "Price (Rs.L)"], ...members]), "Team Members");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
