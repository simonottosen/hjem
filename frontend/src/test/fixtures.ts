import type { Address, LookupResponse } from "@/lib/types";

export function address(fields: Partial<Address> = {}): Address {
  return {
    full_txt: "Testvej 1, 2100 København Ø",
    street_name: "Testvej",
    street_number: "1",
    floor: null,
    door: null,
    zipcode: "2100",
    municipality_code: "101",
    lat: 55.7,
    long: 12.58,
    building_size: 100,
    property_size: 0,
    basement_size: 0,
    rooms: 4,
    built_year: 1930,
    monthly_owner_expense_dkk: 0,
    energy_marking: "c",
    ...fields,
  };
}

// A lookup of Testvej 1 with nothing found around it, to add to.
export function response(fields: Partial<LookupResponse> = {}): LookupResponse {
  return {
    primary_idx: 0,
    addresses: [address()],
    sales: [],
    ranges: null,
    sqmeters: { global: {}, projections: [] },
    ...fields,
  };
}
