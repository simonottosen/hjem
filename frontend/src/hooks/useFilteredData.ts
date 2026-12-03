import { useMemo } from "react";
import type { LookupResponse } from "@/lib/types";
import { computeCompsEstimate } from "@/lib/compute";

/**
 * Filters a LookupResponse by excluding certain address indices,
 * then recomputes the comps estimate from the remaining sales. Returns the
 * original data unchanged when no addresses are excluded.
 *
 * The yearly kr/m² means (`sqmeters`) are the server's, from every sale in
 * the area, and are kept as they are. They are the market index every comp
 * is adjusted by: a comp's price is scaled by the latest year's mean over the
 * mean of the year it sold in. Excluding a sale says it is no comparable for
 * this home, not that the market stood elsewhere, so it changes which comps
 * count and not the level they are adjusted to. Recomputing the means from
 * the remaining sales did the second as well, and the latest year is the one
 * with fewest sales: on Aldershvilevej 10 (r=500) its six sales set the level,
 * and unticking the three newest took its mean from 63,633 to 49,946 kr/m²
 * and the estimate from 8.21 to 6.10 M kr, with every older comp marked down
 * by the same fifth. With the means kept it is 7.90 M kr. The means the page
 * computed could also differ from the server's before anything was taken out:
 * it ran no IQR filter, so an outlying sale of the home itself, which the
 * server keeps in the list but leaves out of the mean, counted, and it divided
 * by the sale's own size where the server takes the address's. Then the first
 * exclusion moved the estimate even when it took out no comp that counted.
 */
export function useFilteredData(
  data: LookupResponse | null,
  excludedAddrs: Set<number>
): LookupResponse | null {
  return useMemo(() => {
    if (!data || !data.addresses || !data.sales) return data;
    if (excludedAddrs.size === 0) return data;

    const addresses = data.addresses;
    const primaryIdx = data.primary_idx;

    // Filter sales: remove excluded addresses (never exclude primary)
    const filteredSales = data.sales.filter(
      (s) => s.addr_idx === primaryIdx || !excludedAddrs.has(s.addr_idx)
    );

    // Recompute comps estimate from filtered sales
    const compsEstimate = computeCompsEstimate(
      addresses[primaryIdx],
      addresses,
      filteredSales,
      data.sqmeters.global
    );

    return {
      ...data,
      sales: filteredSales,
      comps_estimate: compsEstimate,
    };
  }, [data, excludedAddrs]);
}
