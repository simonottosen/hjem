package hjem

import (
	"math"
	"testing"
	"time"
)

// Four comps at the same distance from the primary, two of them north and
// south and two east and west, priced differently along each axis. Distance is
// the only weight that can tell them apart — size, rooms, build year and sale
// date are identical — so a distance that is isotropic has to return the
// midpoint of the two prices.
//
// Reading the coordinate columns in declared order does not: it evaluates the
// cos(lat) term at Copenhagen's longitude, which leaves north-south about right
// and stretches east-west by 1.77x. The east and west comps then look 443 m
// away rather than 250 m, carry less weight for it, and the estimate lands at
// 38,167 kr/m² instead of 40,000.
func TestCompsDistanceIsIsotropic(t *testing.T) {
	const (
		originLat = 55.6761 // Copenhagen
		originLon = 12.5683
		metre     = 1.0 / 111195.0 // degrees of latitude
	)
	// A degree of longitude is shorter than a degree of latitude by cos(lat).
	eastMetre := metre / math.Cos(originLat*math.Pi/180)

	// Crossed over, like mapAddr in mapplan_test.go: Address stores x in
	// .Latitude and y in .Longtitude, so writing them straight through would
	// let the test agree with a reader that takes the fields at face value.
	at := func(lat, lon float64) *Address {
		return &Address{
			Latitude: lon, Longtitude: lat,
			BoligaBuildingSize: 100, BoligaRooms: 3, BoligaBuiltYear: 1932,
		}
	}
	primary := at(originLat, originLon)
	addrs := []*Address{
		primary,
		at(originLat+250*metre, originLon),
		at(originLat-250*metre, originLon),
		at(originLat, originLon+250*eastMetre),
		at(originLat, originLon-250*eastMetre),
	}

	when := time.Date(2024, 5, 1, 0, 0, 0, 0, time.UTC)
	sale := func(idx, amount int) *JSONSale {
		return &JSONSale{AddrIndex: idx, Amount: amount, SqMeters: 100,
			Rooms: 3, BuildYear: 1932, When: when}
	}
	sales := []*JSONSale{
		sale(1, 3_000_000), sale(2, 3_000_000), // 30,000 kr/m², north and south
		sale(3, 5_000_000), sale(4, 5_000_000), // 50,000 kr/m², east and west
	}

	// One priced year, equal to neither side's price, so the market adjustment
	// is the identity for every comp and cannot skew the average.
	globalAgg := map[time.Time]Aggregation{
		time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC): {Mean: 40000, N: 4},
	}

	est := ComputeCompsEstimate(primary, addrs, sales, globalAgg)
	if est == nil {
		t.Fatal("ComputeCompsEstimate returned nil, want an estimate from four comps")
	}
	if got, want := est.SqmPrice, 40000; math.Abs(float64(got-want)) > 400 {
		t.Errorf("%d kr/m², want %d ± 400 — the east-west comps were weighted as if they were further away than the north-south ones",
			got, want)
	}
}

// The benchmark of a past date prices the neighbours at that year's level and
// leans on the sales nearest the date, whichever side of it they fall.
func TestCompsBenchmarkAsOfAPastDate(t *testing.T) {
	at := func(lat float64) *Address {
		return &Address{Latitude: 12.5683, Longtitude: lat,
			BoligaBuildingSize: 100, BoligaRooms: 3, BoligaBuiltYear: 1932}
	}
	addrs := []*Address{at(55.6761), at(55.6762), at(55.6763), at(55.6764), at(55.6765)}
	sale := func(idx, amount, year int) *JSONSale {
		return &JSONSale{AddrIndex: idx, Amount: amount, SqMeters: 100, Rooms: 3, BuildYear: 1932,
			When: time.Date(year, 6, 1, 0, 0, 0, 0, time.UTC)}
	}
	// Each sold at exactly its year's mean, so adjusted to any year every
	// comp is worth that year's mean and the benchmark has no spread.
	sales := []*JSONSale{
		sale(1, 2_000_000, 2014), sale(2, 2_000_000, 2014),
		sale(3, 4_000_000, 2024), sale(4, 4_000_000, 2024),
	}
	year := func(y int) time.Time { return time.Date(y, 1, 1, 0, 0, 0, 0, time.UTC) }
	globalAgg := map[time.Time]Aggregation{year(2014): {Mean: 20000, N: 2}, year(2024): {Mean: 40000, N: 2}}

	then := ComputeCompsBenchmark(addrs[0], addrs, sales, globalAgg, time.Date(2014, 9, 1, 0, 0, 0, 0, time.UTC))
	if then == nil || math.Abs(then.SqmPrice-20000) > 1 || then.LogSpread > 1e-9 {
		t.Fatalf("benchmark of 2014 = %+v, want 20,000 kr/m² with no spread", then)
	}
	// The 2014 sales are three months from the date and the 2024 ones ten
	// years, so they carry nearly all the weight.
	if w2014, w2024 := then.comps[0].weight, then.comps[3].weight; w2014 < 10*w2024 {
		t.Errorf("weights %v and %v: sales near the date should dominate", w2014, w2024)
	}
	if got := then.ShareBelow(20001); math.Abs(got-1) > 1e-9 {
		t.Errorf("ShareBelow(20001) = %v, want 1", got)
	}
	if got := then.ShareBelow(20000); got != 0 {
		t.Errorf("ShareBelow(20000) = %v, want 0", got)
	}
}

// A sale listed with a building put up after it sold is the price of the old
// house, or the plot, over the new house's area. It is neither a comp nor part
// of its year's mean. The mirror of the same case in compute.test.ts.
func TestSoldBeforeBuiltIsLeftOut(t *testing.T) {
	at := func(lat float64) *Address {
		return &Address{Latitude: 12.5683, Longtitude: lat,
			BoligaBuildingSize: 100, BoligaRooms: 3, BoligaBuiltYear: 2020}
	}
	addrs := []*Address{at(55.6761), at(55.6762), at(55.6763), at(55.6764), at(55.6765)}
	sale := func(idx, amount, buildYear int) *JSONSale {
		return &JSONSale{AddrIndex: idx, Amount: amount, SqMeters: 100, Rooms: 3, BuildYear: buildYear,
			When: time.Date(2024, 6, 1, 0, 0, 0, 0, time.UTC)}
	}
	sales := []*JSONSale{
		sale(1, 4_000_000, 2020), sale(2, 4_000_000, 2020), sale(3, 4_000_000, 2024),
		sale(4, 1_000_000, 2025), // sold in 2024, the house on the plot built in 2025
	}

	_, agg := SalesStatistics(addrs, sales, 0)
	year := time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)
	if got := agg[year]; got.Mean != 40000 || got.N != 3 {
		t.Fatalf("2024 mean = %+v, want 40,000 kr/m² from the three sales of the buildings that stand", got)
	}

	b := ComputeCompsBenchmark(addrs[0], addrs, sales, agg, time.Date(2024, 9, 1, 0, 0, 0, 0, time.UTC))
	if b == nil || len(b.comps) != 3 || math.Abs(b.SqmPrice-40000) > 1e-6 {
		t.Fatalf("benchmark = %+v, want 40,000 kr/m² from three comps", b)
	}
}

// The numbers compute.test.ts asserts too: the page computes this itself, and
// the two must agree.
func TestAdjustedPremium(t *testing.T) {
	const spread = 0.20
	gap := math.Log(0.82) // bought 18 % under the neighbours

	for _, c := range []struct {
		name        string
		hasOwnSale  bool
		then, today int
		want        float64
	}{
		// Three tenths of the gap are kept.
		{"no answers", true, 0, 0, -0.0595},
		// Worn then, good now: the worn condition explains 0.0861 of the gap,
		// three tenths of the rest are kept, and the good condition adds
		// 0.0861.
		{"renovated", true, 2, 4, 0.0524},
		// The same answer twice: three tenths of the gap, and seven tenths of
		// the step.
		{"worn then and now", true, 2, 2, -0.1198},
		{"never sold, good now", false, 0, 4, 0.0861},
		{"never sold, no answer", false, 3, 0, 0},
	} {
		if got := AdjustedPremium(spread, gap, c.hasOwnSale, c.then, c.today, -1, -1); math.Abs(got-c.want) > 5e-4 {
			t.Errorf("%s: premium = %.4f, want %.4f", c.name, got, c.want)
		}
	}

	// A gap beyond the bound counts as the bound, and a spread outside its
	// limits as the limit.
	if got := AdjustedPremium(spread, -2, true, 0, 0, -1, -1); math.Abs(got+0.15) > 1e-9 {
		t.Errorf("clamped gap: premium = %v, want -0.15", got)
	}
	if got := AdjustedPremium(0.9, 0, false, 0, 5, -1, -1); math.Abs(got-1.755*0.5*0.25) > 1e-9 {
		t.Errorf("wide spread: premium = %v, want the step at the upper limit", got)
	}
	if got := AdjustedPremium(0.01, 0, false, 0, 5, -1, -1); math.Abs(got-1.755*0.5*0.08) > 1e-9 {
		t.Errorf("narrow spread: premium = %v, want the step at the lower limit", got)
	}
}

// The measured premium of a young house, used when its condition is not
// given: compute.test.ts asserts the same numbers.
func TestAgePremium(t *testing.T) {
	for age, want := range map[int]float64{-1: 0, 0: 0.058, 5: 0.058, 6: 0.036, 10: 0.036, 15: 0.026, 25: 0.012, 26: 0} {
		if got := AgePremium(age); got != want {
			t.Errorf("AgePremium(%d) = %v, want %v", age, got, want)
		}
	}

	gap := math.Log(0.82)
	// Built four years ago, never sold: the age alone lifts it.
	if got := AdjustedPremium(0.2, 0, false, 0, 0, -1, 4); math.Abs(got-0.058) > 1e-9 {
		t.Errorf("young, unanswered: premium = %v, want 0.058", got)
	}
	// An answer replaces the age.
	if got := AdjustedPremium(0.2, 0, false, 0, 3, -1, 4); got != 0 {
		t.Errorf("young, answered Middel: premium = %v, want 0", got)
	}
	// Bought new (age 1) and now 12: the age explains 0.058 of the purchase
	// gap, and is worth 0.026 today.
	want := 0.026 + OwnGapWeight*(gap-0.058)
	if got := AdjustedPremium(0.2, gap, true, 0, 0, 1, 12); math.Abs(got-want) > 1e-9 {
		t.Errorf("bought new: premium = %v, want %v", got, want)
	}
}

// A sale in its house's build year far under the year's level is the plot's,
// and no comp; one at a new house's price is.
func TestSoldAsPlotIsLeftOut(t *testing.T) {
	at := func(lat float64) *Address {
		return &Address{Latitude: 12.5683, Longtitude: lat,
			BoligaBuildingSize: 100, BoligaRooms: 3, BoligaBuiltYear: 2024}
	}
	addrs := []*Address{at(55.6761), at(55.6762), at(55.6763), at(55.6764), at(55.6765)}
	sale := func(idx, amount int) *JSONSale {
		return &JSONSale{AddrIndex: idx, Amount: amount, SqMeters: 100, Rooms: 3, BuildYear: 2024,
			When: time.Date(2024, 6, 1, 0, 0, 0, 0, time.UTC)}
	}
	sales := []*JSONSale{sale(1, 4_000_000), sale(2, 4_000_000), sale(3, 4_000_000), sale(4, 1_000_000)}
	agg := map[time.Time]Aggregation{time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC): {Mean: 40000, N: 4}}

	b := ComputeCompsBenchmark(addrs[0], addrs, sales, agg, time.Date(2024, 9, 1, 0, 0, 0, 0, time.UTC))
	if b == nil || len(b.comps) != 3 || math.Abs(b.SqmPrice-40000) > 1e-6 {
		t.Fatalf("benchmark = %+v, want 40,000 kr/m² from the three houses", b)
	}
	if soldAsPlot(sales[0], addrs[1], 40000, 40000) {
		t.Error("a new house at the year's level was taken for a plot")
	}
}
