from __future__ import annotations

import random
import sys
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

# Allow running directly as `python scripts/seed_data.py` from `backend/`.
BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.base import SessionLocal, init_db
from app.db.models import Agent, Cluster, Location, PriceRun, Product, Retailer, utcnow
from app.services.clustering import ClusteringService
from app.services.price_feed import PriceFeedService, PriceQuoteInput

UP_DARK_STORES = [
    {
        "name": "Barabanki Dark Store",
        "district": "Barabanki",
        "state": "Uttar Pradesh",
        "dark_store_code": "UP-BBK-01",
        "pin_codes": ["225001", "225002", "225120", "225121", "225204"],
    },
    {
        "name": "Lucknow Dark Store",
        "district": "Lucknow",
        "state": "Uttar Pradesh",
        "dark_store_code": "UP-LKO-01",
        "pin_codes": ["226001", "226010", "226021", "226028", "226101"],
    },
    {
        "name": "Sitapur Dark Store",
        "district": "Sitapur",
        "state": "Uttar Pradesh",
        "dark_store_code": "UP-STP-01",
        "pin_codes": ["261001", "261125", "261201", "261303", "261401"],
    },
    {
        "name": "Hardoi Dark Store",
        "district": "Hardoi",
        "state": "Uttar Pradesh",
        "dark_store_code": "UP-HRD-01",
        "pin_codes": ["241001", "241121", "241204", "241301", "241404"],
    },
]

AGRI_AGENTS = [
    {
        "name": "Rahul Verma",
        "phone": "+919839011001",
        "email": "rahul.verma@gramik.in",
        "active": True,
        "primary_districts": ["Barabanki", "Lucknow"],
    },
    {
        "name": "Priya Tiwari",
        "phone": "+919839011002",
        "email": "priya.tiwari@gramik.in",
        "active": True,
        "primary_districts": ["Sitapur"],
    },
    {
        "name": "Amit Yadav",
        "phone": "+919839011003",
        "email": "amit.yadav@gramik.in",
        "active": True,
        "primary_districts": ["Hardoi"],
    },
]

# 28 SKUs across Fertilisers, Seeds, Crop Protection, and Crop Nutrition
AGRI_SKUS = [
    # Fertilisers (10 SKUs)
    ("FERT-DAP-IFFCO-50", "IFFCO DAP 50kg", ["dap", "dap 50kg", "iffco dap", "dai", "khad", "डीएपी"], "Fertilisers", "IFFCO", 50.0, "kg", "DAP_50KG", 1350.0),
    ("FERT-DAP-CORO-50", "Coromandel Gromor DAP 50kg", ["coromandel dap", "gromor dap", "dap gromor"], "Fertilisers", "Coromandel", 50.0, "kg", "DAP_50KG", 1358.0),
    ("FERT-DAP-KRIB-50", "KRIBHCO DAP 50kg", ["kribhco dap", "kribco dap"], "Fertilisers", "KRIBHCO", 50.0, "kg", "DAP_50KG", 1345.0),
    ("FERT-UREA-IFFCO-45", "IFFCO Neem Urea 45kg", ["urea", "urea 45kg", "neem urea", "iffco urea", "यूरिया"], "Fertilisers", "IFFCO", 45.0, "kg", "UREA_45KG", 268.0),
    ("FERT-UREA-CHMB-45", "Chambal Uttam Urea 45kg", ["chambal urea", "uttam urea"], "Fertilisers", "Chambal", 45.0, "kg", "UREA_45KG", 272.0),
    ("FERT-UREA-INDG-45", "Indorama Shaktiman Urea 45kg", ["shaktiman urea", "indorama urea"], "Fertilisers", "Indorama", 45.0, "kg", "UREA_45KG", 270.0),
    ("FERT-NPK-IFFCO-50", "IFFCO NPK 12:32:16 50kg", ["npk", "12 32 16", "npk 50kg", "एनपीके"], "Fertilisers", "IFFCO", 50.0, "kg", "NPK_12_32_16_50KG", 1470.0),
    ("FERT-NPK-CORO-50", "Coromandel NPK 12:32:16 50kg", ["coromandel npk", "gromor npk"], "Fertilisers", "Coromandel", 50.0, "kg", "NPK_12_32_16_50KG", 1485.0),
    ("FERT-MOP-IPL-50", "IPL Potash MOP 50kg", ["mop", "potash", "ipl mop", "पोटाश"], "Fertilisers", "IPL", 50.0, "kg", "MOP_50KG", 1650.0),
    ("FERT-SSP-CORO-50", "Gromor Single Super Phosphate 50kg", ["ssp", "super phosphate", "super khad"], "Fertilisers", "Coromandel", 50.0, "kg", "SSP_50KG", 460.0),
    # Seeds (6 SKUs)
    ("SEED-MAIZE-DKC-5", "Bayer Dekalb Hybrid Maize 5kg", ["maize", "makka", "dekalb", "maize seed", "मक्का बीज"], "Seeds", "Bayer", 5.0, "kg", "MAIZE_SEED_5KG", 1420.0),
    ("SEED-MAIZE-PIO-5", "Pioneer P3396 Maize Seed 5kg", ["pioneer maize", "p3396", "makka beej"], "Seeds", "Pioneer", 5.0, "kg", "MAIZE_SEED_5KG", 1450.0),
    ("SEED-PADDY-ARZ-3", "Bayer Arize 6444 Gold Paddy 3kg", ["paddy", "dhan", "arize 6444", "धान बीज"], "Seeds", "Bayer", 3.0, "kg", "PADDY_SEED_3KG", 980.0),
    ("SEED-PADDY-SYNG-3", "Syngenta NK 5251 Paddy 3kg", ["syngenta paddy", "nk5251"], "Seeds", "Syngenta", 3.0, "kg", "PADDY_SEED_3KG", 960.0),
    ("SEED-MUST-PIO-1", "Pioneer 45S46 Mustard Seed 1kg", ["mustard", "sarson", "45s46", "सरसों बीज"], "Seeds", "Pioneer", 1.0, "kg", "MUSTARD_SEED_1KG", 740.0),
    ("SEED-WHEAT-HD2967-40", "Certified Wheat HD-2967 40kg", ["wheat", "gehu", "hd 2967", "गेहूं बीज"], "Seeds", "Gramik Select", 40.0, "kg", "WHEAT_SEED_40KG", 1680.0),
    # Crop Protection (6 SKUs)
    ("CROP-GLYP-BAY-1L", "Bayer Roundup Glyphosate 1L", ["glyphosate", "roundup", "ghas marne ki dawa", "राउंडअप"], "Crop Protection", "Bayer", 1.0, "L", "GLYPHOSATE_1L", 435.0),
    ("CROP-GLYP-UPL-1L", "UPL Sweep Glyphosate 1L", ["upl sweep", "sweep 1l"], "Crop Protection", "UPL", 1.0, "L", "GLYPHOSATE_1L", 415.0),
    ("CROP-IMID-BAY-250", "Bayer Confidor Imidacloprid 250ml", ["imidacloprid", "confidor", "keede ki dawa"], "Crop Protection", "Bayer", 250.0, "ml", "IMIDA_250ML", 390.0),
    ("CROP-IMID-ADAMA-250", "ADAMA Kohinoor Imidacloprid 250ml", ["kohinoor", "adama imida"], "Crop Protection", "ADAMA", 250.0, "ml", "IMIDA_250ML", 365.0),
    ("CROP-MANC-UPL-1K", "UPL Saaf Mancozeb + Carbendazim 1kg", ["saaf", "mancozeb", "fungicide", "फफूंदनाशक"], "Crop Protection", "UPL", 1.0, "kg", "FUNGICIDE_1KG", 640.0),
    ("CROP-CHLR-SYNG-1L", "Syngenta Chlorpyrifos 20% EC 1L", ["chlorpyrifos", "dimak dawa", "chloro 1l"], "Crop Protection", "Syngenta", 1.0, "L", "CHLORO_1L", 350.0),
    # Crop Nutrition (6 SKUs)
    ("NUTR-ZINC-IFFCO-500", "IFFCO Chelated Zinc EDTA 500g", ["zinc", "chelated zinc", "जिंक"], "Nutrition", "IFFCO", 500.0, "g", "ZINC_500G", 380.0),
    ("NUTR-ZINC-ARIES-500", "Aries Chelamin Zinc 500g", ["chelamin", "aries zinc"], "Nutrition", "Aries", 500.0, "g", "ZINC_500G", 395.0),
    ("NUTR-SULP-UPL-3K", "UPL Cosavet Sulphur 90% WDG 3kg", ["sulphur", "cosavet", "gandhak", "सल्फर"], "Nutrition", "UPL", 3.0, "kg", "SULPHUR_3KG", 340.0),
    ("NUTR-SULP-SYNG-3K", "Syngenta Thiovit Sulphur 3kg", ["thiovit", "syngenta sulphur"], "Nutrition", "Syngenta", 3.0, "kg", "SULPHUR_3KG", 355.0),
    ("NUTR-WSF-1919-1K", "Coromandel NPK 19:19:19 WSF 1kg", ["19 19 19", "wsf", "water soluble"], "Nutrition", "Coromandel", 1.0, "kg", "WSF_1KG", 175.0),
    ("NUTR-HUMIC-5K", "Bio Humic Granules Soil Booster 5kg", ["humic", "zyam", "granules"], "Nutrition", "Gramik Bio", 5.0, "kg", "HUMIC_5KG", 420.0),
]

SHOP_PREFIXES = [
    "Sharma", "Verma", "Tiwari", "Yadav", "Patel", "Singh", "Maurya", "Gupta",
    "Mishra", "Chaudhary", "Dwivedi", "Awasthi", "Srivastava", "Kushwaha",
    "Pal", "Chauhan", "Rathore", "Shukla", "Pandey", "Tripathi",
    "Avadh", "Ganga", "Kisan", "Harit", "Annadata",
]
SHOP_SUFFIXES = ["Khad Bhandar", "Krishi Kendra", "Agro Traders", "Beej Bhandar"]
FIRST_NAMES = [
    "Ramesh", "Suresh", "Mahesh", "Dinesh", "Rajesh", "Mukesh", "Anil", "Sunil",
    "Vinod", "Manoj", "Pankaj", "Deepak", "Ashok", "Santosh", "Pradeep", "Arvind",
    "Rakesh", "Nitin", "Gaurav", "Vikas",
]


def seed_all(db: Session, num_runs: int = 24) -> dict[str, int]:
    """Populate database idempotently with 4 UP districts, 28 SKUs, 3 agents, 100 retailers, and 24 hourly runs."""
    init_db(target_engine=db.get_bind())
    rng = random.Random(202612)

    # 1. Locations (4 UP Districts / Dark Stores)
    existing_locs = {loc.dark_store_code: loc for loc in db.scalars(select(Location)).all()}
    for loc_data in UP_DARK_STORES:
        if loc_data["dark_store_code"] not in existing_locs:
            db.add(Location(**loc_data))
    db.flush()
    locations = db.scalars(select(Location).order_by(Location.id)).all()

    # 2. Agents (3 Human Sales Agents)
    existing_agents = {a.phone: a for a in db.scalars(select(Agent)).all()}
    for agent_data in AGRI_AGENTS:
        if agent_data["phone"] not in existing_agents:
            db.add(Agent(**agent_data))
    db.flush()

    # 3. Products (28 SKUs)
    existing_products = {p.sku_code: p for p in db.scalars(select(Product)).all()}
    for sku_code, name, aliases, category, brand, pack_size, unit, comp_group, base_price in AGRI_SKUS:
        if sku_code not in existing_products:
            db.add(
                Product(
                    sku_code=sku_code,
                    name=name,
                    aliases=aliases,
                    category=category,
                    brand=brand,
                    pack_size=pack_size,
                    unit=unit,
                    comparable_group=comp_group,
                    base_price=Decimal(str(base_price)),
                    stock_status="Available",
                )
            )
    db.flush()
    products = db.scalars(select(Product).order_by(Product.id)).all()
    dap_ids = [p.id for p in products if p.comparable_group == "DAP_50KG"]
    urea_ids = [p.id for p in products if p.comparable_group == "UREA_45KG"]
    all_product_ids = [p.id for p in products]

    # 4. Retailers (100 UP Retailers across the 4 districts)
    if (db.scalar(select(func.count(Retailer.id))) or 0) < 100:
        existing_phones = set(db.scalars(select(Retailer.phone)).all())
        for idx in range(100):
            phone = f"+91979500{idx:04d}"
            if phone in existing_phones:
                continue
            loc = locations[idx % len(locations)]
            pin_code = loc.pin_codes[idx % len(loc.pin_codes)]
            prefix = SHOP_PREFIXES[idx % len(SHOP_PREFIXES)]
            suffix = SHOP_SUFFIXES[(idx // len(SHOP_PREFIXES)) % len(SHOP_SUFFIXES)]
            owner = f"{FIRST_NAMES[idx % len(FIRST_NAMES)]} {prefix if idx % 2 == 0 else 'Kumar'}"
            if idx == 0:
                shop_name = "Sharma Khad Bhandar"
                owner = "Ramesh Sharma"
                loc = locations[0]
                pin_code = "225001"
            else:
                shop_name = f"{prefix} {suffix}"

            preferred = [dap_ids[idx % len(dap_ids)], urea_ids[idx % len(urea_ids)]]
            extra = rng.sample(all_product_ids, k=2)
            db.add(
                Retailer(
                    phone=phone,
                    shop_name=shop_name,
                    owner_name=owner,
                    pin_code=pin_code,
                    district=loc.district,
                    language="hi" if idx % 5 != 4 else "en",
                    preferred_skus=sorted(set(preferred + extra)),
                    onboarded=True,
                )
            )
        db.flush()

    db.commit()

    # 5. Historical 24 Hourly Price Runs + Clusters & 24h Trend History
    existing_runs = db.scalar(select(func.count(PriceRun.id))) or 0
    feed_service = PriceFeedService()
    cluster_service = ClusteringService()
    if existing_runs < num_runs:
        now = utcnow()
        for step in range(existing_runs, num_runs):
            run_time = now - timedelta(hours=(num_runs - 1 - step))
            idem_key = f"seed:hour_{step + 1:02d}"
            if step == 0:
                quotes = []
                for prod in products:
                    for loc in locations:
                        offset = {
                            "Barabanki": 0.995,
                            "Lucknow": 1.000,
                            "Sitapur": 1.005,
                            "Hardoi": 0.990,
                        }.get(loc.district, 1.0)
                        px = round(float(prod.base_price) * offset)
                        quotes.append(PriceQuoteInput(sku_id=prod.id, location_id=loc.id, price=Decimal(str(px))))
            elif step == num_runs - 2:
                quotes = feed_service.generate_simulated_quotes(
                    db,
                    shock_district="Sitapur",
                    shock_group="DAP_50KG",
                    shock_pct=4.8,
                    seed=1000 + step,
                )
            else:
                quotes = feed_service.generate_simulated_quotes(db, seed=1000 + step)

            res = feed_service.ingest_batch(
                db=db,
                quotes=quotes,
                source="seed",
                idempotency_key=idem_key,
                recorded_at=run_time,
            )
            cluster_service.recompute(
                db,
                run_id=res.run_id,
                recorded_at=run_time,
                sync_retailers=(step == num_runs - 1),
            )

    if (db.scalar(select(func.count(Cluster.id)).where(Cluster.is_active.is_(True))) or 0) == 0:
        latest_run = db.scalar(select(PriceRun).order_by(PriceRun.id.desc()))
        if latest_run is not None:
            cluster_service.recompute(db, run_id=latest_run.id)

    return {
        "products": db.scalar(select(func.count(Product.id))) or 0,
        "locations": db.scalar(select(func.count(Location.id))) or 0,
        "agents": db.scalar(select(func.count(Agent.id))) or 0,
        "retailers": db.scalar(select(func.count(Retailer.id))) or 0,
        "price_runs": db.scalar(select(func.count(PriceRun.id))) or 0,
        "clusters": db.scalar(select(func.count(Cluster.id)).where(Cluster.is_active.is_(True))) or 0,
    }


def main() -> None:
    """CLI entrypoint for seeding Gramik database."""
    with SessionLocal() as db:
        summary = seed_all(db)
    print(f"Seed complete: {summary}")


if __name__ == "__main__":
    main()
