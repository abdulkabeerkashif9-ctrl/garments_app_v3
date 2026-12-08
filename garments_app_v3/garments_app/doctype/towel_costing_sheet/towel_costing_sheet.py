# Copyright (c) 2022, Unilink Enterprise and contributors
# For license information, please see license.txt

import json

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, flt


class TowelCostingSheet(Document):
	def on_update(self):
		# 2026-09-28 (feature v3) - Master Towel Costing is no longer a
		# mandatory master field (hidden + optional on the form), so a
		# sheet can exist without one - nothing to roll this sheet's
		# width/length/qty up into in that case.
		if not self.master_towel_costing:
			return
		doc = frappe.get_doc("Master Towel Costing", self.master_towel_costing)
		if not frappe.db.exists("Master Towel Costing Item", {"parent":self.master_towel_costing, "towel_costing_sheet":self.name}):
			doc.append("items", {
				"towel_costing_sheet": self.name
			})
		else:
			for row in doc.items:
				if row.towel_costing_sheet == self.name:
					row.width = self.width
					row.length = self.length
					row.qty = self.qty

		doc.setup_materials()
		doc.save()

	def before_submit(self):
		# a draft can be saved with any ratio; submission needs every article's raw material rows to total 100
		missing = []
		materials = self.materials or []
		for article in dict.fromkeys(d.article for d in (self.finish_item_towel_costing or []) if d.article):
			total = sum(flt(m.ratio) for m in materials if m.item == article)
			if abs(total - 100) > 0.001:
				missing.append(_("{0} (ratio total {1})").format(article, total))
		if missing:
			frappe.throw(
				_("Cannot submit: ratio must total 100 for every finish item. Not defined for: {0}").format(", ".join(missing)),
				title=_("Ratio not defined"),
			)


@frappe.whitelist()
def make_sales_order(source_name, target_doc=None):
	"""Build (or append to) a Sales Order from this sheet's Finish Item Towel
	Costing rows - one item per article, qty 1, referencing this sheet.

	Used both by the "Create > Sales Order" button on Towel Costing Sheet
	(target_doc is empty - a new Sales Order is created) and by the
	"Get Items From > Towel Costing Sheet" button on Sales Order itself
	(target_doc is the Sales Order currently being edited).
	"""
	source = frappe.get_doc("Towel Costing Sheet", source_name)

	if not target_doc:
		target_doc = frappe.new_doc("Sales Order")
	elif isinstance(target_doc, str):
		target_doc = frappe.get_doc(json.loads(target_doc))

	# Number of colors per finish item, from the Create button's popup: one
	# Sales Order row per color (default 1 when nothing was asked).
	color_counts = (frappe.flags.get("args") or {}).get("color_counts") or {}
	if isinstance(color_counts, str):
		color_counts = json.loads(color_counts)

	seen = set()
	for row in source.finish_item_towel_costing or []:
		if not row.article or row.article in seen:
			continue
		seen.add(row.article)

		item_name, stock_uom = frappe.db.get_value("Item", row.article, ["item_name", "stock_uom"]) or (None, None)
		colors = max(1, cint(color_counts.get(row.article, 1)))

		for _i in range(colors):
			target_doc.append("items", {
				"item_code": row.article,
				"item_name": item_name,
				"uom": stock_uom,
				"stock_uom": stock_uom,
				"conversion_factor": 1,
				"qty": 1,
				"custom_towel_costing_sheet": source.name
			})

	return target_doc
