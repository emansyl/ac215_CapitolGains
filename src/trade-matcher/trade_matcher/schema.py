"""Data types shared by every step: one PTR row (Trade) and one answer (Match)."""

from dataclasses import asdict, dataclass, field

# House asset type codes (https://fd.house.gov/reference/asset-type-codes.aspx), the "[ST]" after each asset.
ASSET_TYPE_CODES = {
    "4K": "401K and other non-federal retirement accounts",
    "5C": "529 college savings plan",
    "5F": "529 portfolio",
    "5P": "529 prepaid tuition plan",
    "AB": "asset-backed securities",
    "BA": "bank accounts, money market accounts and CDs",
    "BK": "brokerage accounts",
    "CO": "collectibles",
    "CS": "corporate securities (bonds and notes)",
    "CT": "cryptocurrency",
    "DB": "defined benefit pension",
    "DO": "debts owed to the filer",
    "DS": "delaware statutory trust",
    "EF": "exchange traded funds (ETF)",
    "EQ": "excepted/qualified blind trust",
    "ET": "exchange traded notes",
    "FA": "farms",
    "FE": "foreign exchange (currency)",
    "FN": "fixed annuity",
    "FU": "futures",
    "GS": "government securities and agency debt",
    "HE": "hedge funds and private equity funds (non-EIF)",
    "HN": "hedge funds and private equity funds (EIF)",
    "IC": "investment club",
    "IH": "IRA (held in cash)",
    "IP": "intellectual property and royalties",
    "IR": "IRA",
    "MA": "managed accounts",
    "MF": "mutual funds",
    "MO": "ownership interest (holding investment)",
    "OI": "ownership interest (engaged in a trade or business)",
    "OL": "other life insurance",
    "OP": "stock options",
    "OT": "other",
    "PE": "pensions",
    "PM": "precious metals",
    "PS": "stock (not publicly traded)",
    "RE": "real estate invest. trust (REIT)",
    "RP": "real property",
    "RS": "restricted stock units (RSUs)",
    "SA": "stock appreciation right",
    "ST": "stocks (including ADRs)",
    "TR": "trust",
    "VA": "variable annuity",
    "VI": "variable insurance",
    "WU": "whole/universal insurance",
}

# Codes whose rows can name a listed company or fund with a ticker. Everything else (Treasuries, bank accounts,
# private LLCs, mutual funds without exchange tickers...) should come back ticker=None, never a guessed ticker.
TICKERED_CODES = {"ST", "OP", "EF", "RS", "SA", "ET", "RE"}

TXN_TYPES = {"P": "Buy", "S": "Sell", "S (partial)": "Sell (partial)", "E": "Exchange"}


@dataclass
class Trade:
    """One row of a House periodic transaction report."""

    doc_id: str
    member: str
    asset_text: str  # e.g. "Apple Inc. - Common Stock (AAPL)", without the [ST] code
    asset_type_code: str | None  # e.g. "ST"
    txn_type: str | None  # P | S | S (partial) | E; None on OCR rows (a tick box on the paper form)
    trade_date: str | None  # ISO date
    notification_date: str | None
    amount_range: str | None
    owner: str | None = None  # SP (spouse), DC (dependent child), JT (joint) or None (the member)
    filing_url: str | None = None
    state_district: str | None = None
    ocr: bool = False  # read from a scanned paper form by OCR (predicted, never used as a training label)

    def to_dict(self):
        return asdict(self)


@dataclass
class Match:
    """The answer for one asset: its ticker (or None), and whether we're sure."""

    ticker: str | None
    asset_type: str | None = None
    unsure: bool = False  # MS1 rule: uncertain matches are flagged, never presented as fact
    method: str = "rules"  # rules | model | explicit
    model_version: str | None = None
    extra: dict = field(default_factory=dict)

    def to_dict(self):
        d = asdict(self)
        d.pop("extra")
        return {**d, **self.extra}
