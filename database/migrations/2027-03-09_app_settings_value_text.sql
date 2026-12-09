-- app_settings.value was VARCHAR(255). Billing rules keeps every product's price, and each country's
-- own price for it, in one setting each (addon_prices, addon_prices_by_region), which passes 255
-- characters after a handful of prices, and the save failed. TEXT holds any of them. Widening only,
-- so it is safe to repeat and changes no value.
ALTER TABLE app_settings ALTER COLUMN value TYPE TEXT;
