package hjem

import (
	"fmt"
	"math"
	"sort"
	"time"
)

const (
	// Time decay: half-life ~2.3 years
	timeLambda = 0.3

	// Size similarity: σ = 25% difference
	sizeSigma = 0.25

	// Room similarity: σ = 1.5 rooms
	roomSigma = 1.5

	// Build year similarity: σ = 20 years
	ageSigma = 20.0

	// Distance: half-weight at 200m
	distHalf = 0.2 // km

	// Maximum comparables to use
	maxComps = 30

	// Minimum comparables required
	minComps = 3
)

type CompsEstimate struct {
	Value      int    `json:"value"`      // Point estimate in DKK
	SqmPrice   int    `json:"sqm_price"`  // Estimated price per m²
	Low        int    `json:"low"`        // Lower bound
	High       int    `json:"high"`       // Upper bound
	Confidence string `json:"confidence"` // "high", "medium", "low"
	NumComps   int    `json:"num_comps"`  // Number of comparable sales used
}

type compCandidate struct {
	adjustedSqmPrice float64
	weight           float64
}

// ComputeCompsEstimate runs a weighted comparable sales analysis.
// It market-adjusts historical prices using the area trend, then weights
// each sale by recency, size/room/age similarity, and geographic distance.
func ComputeCompsEstimate(
	primary *Address,
	addrs []*Address,
	sales []*JSONSale,
	globalAgg map[time.Time]Aggregation,
) *CompsEstimate {
	b := ComputeCompsBenchmark(primary, addrs, sales, globalAgg, time.Now())
	if b == nil {
		return nil
	}

	primarySize := float64(primary.BoligaBuildingSize)
	estValue := b.SqmPrice * primarySize
	low := (b.SqmPrice - b.std) * primarySize
	high := (b.SqmPrice + b.std) * primarySize

	if low < 0 {
		low = 0
	}

	// Confidence assessment
	confidence := "low"
	nComps := len(b.comps)
	rangeWidth := high - low
	rangePct := rangeWidth / estValue

	if nComps >= 15 && b.totalWeight > 3.0 && rangePct < 0.3 {
		confidence = "high"
	} else if nComps >= 8 && b.totalWeight > 1.5 && rangePct < 0.5 {
		confidence = "medium"
	}

	return &CompsEstimate{
		Value:      int(math.Round(estValue)),
		SqmPrice:   int(math.Round(b.SqmPrice)),
		Low:        int(math.Round(low)),
		High:       int(math.Round(high)),
		Confidence: confidence,
		NumComps:   nComps,
	}
}

// CompsBenchmark is what the comparable neighbours sold for per m² as of a
// date: the comps estimate before it is multiplied by the home's size.
type CompsBenchmark struct {
	SqmPrice float64 // weighted mean, kr/m² at the date's price level
	// LogSpread is the weighted standard deviation of the comps' log prices:
	// how far, in relative terms, one comparable home typically sells from
	// the next. It is what a home's own gap to the benchmark is measured
	// against.
	LogSpread float64

	std         float64 // weighted standard deviation, kr/m²
	totalWeight float64
	comps       []compCandidate
}

// ShareBelow is the weighted share of the comps that sold for less per m²
// than sqmPrice.
func (b *CompsBenchmark) ShareBelow(sqmPrice float64) float64 {
	var below float64
	for _, c := range b.comps {
		if c.adjustedSqmPrice < sqmPrice {
			below += c.weight
		}
	}
	return below / b.totalWeight
}

// ComputeCompsBenchmark is the comparable sales analysis as of asOf. Today's
// estimate is the case asOf = now. For an earlier date it answers what the
// neighbours were selling for when the home itself was sold, which is what
// its own price has to be held against: prices are adjusted to that year's
// level instead of the latest, and a sale counts for less the further it lies
// from the date on either side. Sales after the date are used, because the
// question is what the home was worth then, not what could have been known.
func ComputeCompsBenchmark(
	primary *Address,
	addrs []*Address,
	sales []*JSONSale,
	globalAgg map[time.Time]Aggregation,
	asOf time.Time,
) *CompsBenchmark {
	if primary == nil || primary.BoligaBuildingSize == 0 {
		return nil
	}

	// The price level to adjust to: the mean of asOf's year, or of the
	// closest priced year. For asOf = now that is the latest one.
	targetMean := closestYearMean(globalAgg, asOf.Year())
	if targetMean == 0 {
		return nil
	}

	primarySize := float64(primary.BoligaBuildingSize)
	primaryRooms := float64(primary.BoligaRooms)
	primaryBuildYear := float64(primary.BoligaBuiltYear)
	// Via addrLatLon because Address stores x in .Latitude and y in .Longtitude.
	// Read at face value the two points are still consistent with each other, so
	// this produced a plausible number rather than an obvious one: what it got
	// wrong was the cos(lat) term that shrinks a degree of longitude, evaluated
	// at Copenhagen's 12.5°E instead of its 55.7°N. East-west separation came
	// out 1.77x too large and north-south about right, so a comp 250 m along the
	// street was weighted as one 450 m away while its neighbour behind the
	// building was weighted correctly.
	primaryLat, primaryLon := addrLatLon(*primary)

	var candidates []compCandidate

	for _, s := range sales {
		// Skip primary address's own sales
		if s.AddrIndex == 0 {
			continue
		}

		if soldBeforeBuilt(s, addrs[s.AddrIndex]) {
			continue
		}

		// Need size for sqm price
		size := s.SqMeters
		if size == 0 {
			addr := addrs[s.AddrIndex]
			size = addr.BoligaBuildingSize
		}
		if size == 0 {
			continue
		}

		saleSqmPrice := float64(s.Amount) / float64(size)
		if saleSqmPrice <= 0 {
			continue
		}

		// Market-adjust to current level
		saleYear, _, _ := s.When.Date()
		saleYearTime, _ := time.Parse("2-1-2006", "1-1-"+itoa(saleYear))
		saleYearMean := float64(globalAgg[saleYearTime].Mean)
		if saleYearMean <= 0 {
			// Try closest year
			saleYearMean = closestYearMean(globalAgg, saleYear)
			if saleYearMean <= 0 {
				continue
			}
		}
		adjustedSqmPrice := saleSqmPrice * (targetMean / saleYearMean)

		// Compute weights
		yearsAway := math.Abs(asOf.Sub(s.When).Hours()) / (24 * 365.25)
		wTime := math.Exp(-timeLambda * yearsAway)

		// Size similarity (% difference)
		saleSize := float64(size)
		sizeDiffPct := (saleSize - primarySize) / primarySize
		wSize := gaussian(sizeDiffPct, sizeSigma)

		// Room similarity
		saleRooms := float64(s.Rooms)
		if saleRooms == 0 {
			addr := addrs[s.AddrIndex]
			saleRooms = float64(addr.BoligaRooms)
		}
		wRooms := 1.0
		if primaryRooms > 0 && saleRooms > 0 {
			wRooms = gaussian(saleRooms-primaryRooms, roomSigma)
		}

		// Build year similarity
		saleBuildYear := float64(s.BuildYear)
		if saleBuildYear == 0 {
			addr := addrs[s.AddrIndex]
			saleBuildYear = float64(addr.BoligaBuiltYear)
		}
		wAge := 1.0
		if primaryBuildYear > 0 && saleBuildYear > 0 {
			wAge = gaussian(saleBuildYear-primaryBuildYear, ageSigma)
		}

		// Geographic distance
		addr := addrs[s.AddrIndex]
		lat, lon := addrLatLon(*addr)
		dist := haversineKm(primaryLat, primaryLon, lat, lon)
		wDist := 1.0 / (1.0 + dist/distHalf)

		weight := wTime * wSize * wRooms * wAge * wDist
		if weight < 1e-6 {
			continue
		}

		candidates = append(candidates, compCandidate{
			adjustedSqmPrice: adjustedSqmPrice,
			weight:           weight,
		})
	}

	if len(candidates) < minComps {
		return nil
	}

	// Select top N by weight
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].weight > candidates[j].weight
	})
	if len(candidates) > maxComps {
		candidates = candidates[:maxComps]
	}

	// Weighted mean
	var sumW, sumWP float64
	for _, c := range candidates {
		sumW += c.weight
		sumWP += c.weight * c.adjustedSqmPrice
	}
	if sumW == 0 {
		return nil
	}
	estSqmPrice := sumWP / sumW

	// Weighted standard deviation
	var sumWVar float64
	for _, c := range candidates {
		diff := c.adjustedSqmPrice - estSqmPrice
		sumWVar += c.weight * diff * diff
	}
	wStd := math.Sqrt(sumWVar / sumW)

	// The same spread in log terms, around the log of the mean.
	var sumWLogVar float64
	for _, c := range candidates {
		diff := math.Log(c.adjustedSqmPrice / estSqmPrice)
		sumWLogVar += c.weight * diff * diff
	}

	return &CompsBenchmark{
		SqmPrice:    estSqmPrice,
		LogSpread:   math.Sqrt(sumWLogVar / sumW),
		std:         wStd,
		totalWeight: sumW,
		comps:       candidates,
	}
}

// soldBeforeBuilt reports a sale of a building that no longer stands. Boliga
// lists every sale with the size and build year of the building on the plot
// today, from BBR, not of the one that was sold. When a house is torn down and
// a new one built after the sale, the row puts the price of the old house, or
// of the bare plot, over the area of the new one: Strøbyvej 5 sold in 2017
// for 2.95 M kr and is listed as 218 m² built in 2025, so it would enter the
// comps as a brand-new house at 27,727 kr/m². In one local sample 4 % of the
// sales were built after the year they sold. A sale in the year it was built
// is kept, because that is usually the first sale of a new house.
func soldBeforeBuilt(s *JSONSale, addr *Address) bool {
	buildYear := s.BuildYear
	if buildYear == 0 {
		buildYear = addr.BoligaBuiltYear
	}
	return buildYear > s.When.UTC().Year()
}

// gaussian returns exp(-(x²)/(2σ²))
func gaussian(x, sigma float64) float64 {
	return math.Exp(-(x * x) / (2 * sigma * sigma))
}

// haversineKm returns distance in km between two lat/lng points.
func haversineKm(lat1, lon1, lat2, lon2 float64) float64 {
	const R = 6371.0 // Earth radius in km
	dLat := (lat2 - lat1) * math.Pi / 180
	dLon := (lon2 - lon1) * math.Pi / 180
	lat1r := lat1 * math.Pi / 180
	lat2r := lat2 * math.Pi / 180

	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1r)*math.Cos(lat2r)*math.Sin(dLon/2)*math.Sin(dLon/2)
	c := 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
	return R * c
}

// latestAggMean returns the mean and year of the most recent aggregation.
func latestAggMean(agg map[time.Time]Aggregation) (float64, time.Time) {
	var latest time.Time
	var mean float64
	for t, a := range agg {
		if t.After(latest) && a.Mean > 0 {
			latest = t
			mean = float64(a.Mean)
		}
	}
	return mean, latest
}

// closestYearMean finds the aggregation mean for the year closest to target.
func closestYearMean(agg map[time.Time]Aggregation, targetYear int) float64 {
	bestDist := math.MaxInt64
	bestMean := 0.0
	for t, a := range agg {
		y, _, _ := t.Date()
		d := y - targetYear
		if d < 0 {
			d = -d
		}
		if d < bestDist && a.Mean > 0 {
			bestDist = d
			bestMean = float64(a.Mean)
		}
	}
	return bestMean
}

func itoa(i int) string {
	return fmt.Sprintf("%d", i)
}

// The estimate adjusted for the home itself. The comps estimate says what the
// neighbours sell for and nothing about this home; indexing the home's own
// purchase price ("Simpel m²-pris") assumes the gap it had to its neighbours
// that day is permanent. Neither is right. Part of a gap is what the home is
// (where it lies, its plot, its layout) and stays. Part is the condition it
// was in, which the owner can change. Part is the luck of one deal, which
// does not come back.
//
// So the home's gap at purchase, in log price per m² over the benchmark of
// that day, is first relieved of what its condition then explains, and what is
// left is kept at OwnGapWeight. The condition it is in now is added on top.
// With no answers this is a blend of the two existing estimates: weight 0 is
// the comps estimate, weight 1 the indexed purchase price.
//
// frontend/src/lib/compute.ts computes the same, and is what the page shows.
const (
	// OwnGapWeight is the share of a home's gap that is still there at its
	// next sale: the slope of the later sale's gap on the earlier one's over
	// homes sold twice. cmd/repeat-sales measured it in December 2026 on 871
	// pairs from 283 homes (flats on Vesterbro, houses in Hvidovre): 0.47
	// over all pairs, and 0.31 ± 0.05 where the later sale is from 2010 on.
	// The second is the one used, because further back too few of the
	// neighbours' sales are on record for the benchmark to hold.
	//
	// It is not a sharp number. By the period of the later sale it is 0.62,
	// 0.03 and 0.18 (2010–14, 2015–19, 2020 on), and any weight from 0 to 0.3
	// predicts the later price about equally well (median error 10.4 % at 0,
	// 10.1 % at 0.3). What the sample does settle is that 1, the indexed
	// purchase price alone, is worse (12.9 %). The 51 pairs of houses show no
	// persistence (-0.05 ± 0.12), which is too few to give houses a weight of
	// their own.
	OwnGapWeight = 0.3

	// How much of the spread between comparable homes is condition. This is
	// an assumption. Sales do not record condition, and the one trace of it in
	// a register did not show: homes BBR says were rebuilt between two sales
	// sold no higher the second time than the rest (cmd/repeat-sales). At 0.5
	// and the widest spread the outermost answers are worth about a fifth
	// either way, which is where studies of renovated Danish homes end.
	conditionWeight = 0.5

	// The comps' log spread is the yardstick for a condition answer, held
	// within these so that neither a street of identical flats nor a handful
	// of mismatched comps sets the size of a step.
	minSpread = 0.08
	maxSpread = 0.25

	// MaxOwnGap bounds a home's gap to its benchmark. Beyond it the likelier
	// explanation is a size on record that is wrong, not a home at half its
	// neighbours' price.
	MaxOwnGap = 0.5
)

// conditionZ places the five condition answers among the homes sold in the
// area: the worst tenth, the next fifth, the middle two fifths, the next
// fifth and the best tenth. Each value is the mean of a standard normal
// within its band, so the answers are steps on the scale the spread is
// measured in. Index 0 is no answer.
var conditionZ = [6]float64{0, -1.755, -0.861, 0, 0.861, 1.755}

// conditionStep is what a condition answer (1 worst to 5 best, 0 for none) is
// worth in log price, where spread is the comps' log spread.
func conditionStep(answer int, spread float64) float64 {
	if answer < 1 || answer > 5 {
		return 0
	}
	return conditionZ[answer] * conditionWeight * math.Max(minSpread, math.Min(maxSpread, spread))
}

// AdjustedPremium is the home's premium over today's benchmark, in log price.
// ownGap is its gap to the benchmark on the day it was bought, and counts only
// when hasOwnSale; then and today are the condition answers.
func AdjustedPremium(spread, ownGap float64, hasOwnSale bool, then, today int) float64 {
	premium := conditionStep(today, spread)
	if hasOwnSale {
		ownGap = math.Max(-MaxOwnGap, math.Min(MaxOwnGap, ownGap))
		premium += OwnGapWeight * (ownGap - conditionStep(then, spread))
	}
	return premium
}
