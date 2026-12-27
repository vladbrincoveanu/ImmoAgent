"""Annuity, loan amount and interest rate estimates."""
import unittest

from Project.Application.helpers.mortgage import MortgageCalculator


def annuity(loan, rate, years):
    monthly, months = rate / 1200, years * 12
    return loan * monthly / (1 - (1 + monthly) ** -months)


class TestMortgageCalculator(unittest.TestCase):
    def test_mortgage_calculator(self):
        for price, down, years, rate in ((380000, 100000, 35, 2.65), (500000, 100000, 30, 3.5),
                                         (300000, 60000, 25, 4.0), (750000, 150000, 35, 3.2)):
            loan = MortgageCalculator.calculate_loan_amount(price, down)
            self.assertEqual(loan, price - down)
            base = MortgageCalculator.calculate_monthly_payment(loan, rate, years, include_fees=False)
            self.assertAlmostEqual(base, annuity(loan, rate, years), delta=0.01)
            parts = MortgageCalculator.get_payment_breakdown(loan, rate, years)
            self.assertEqual(parts['base_payment'], base)
            self.assertAlmostEqual(parts['total_monthly'], sum(parts[key] for key in (
                'base_payment', 'life_insurance', 'property_insurance', 'admin_fees')), delta=0.01)

    def test_interest_rate_estimation(self):
        for year, rate in ((2021, 1.5), (2022, 2.8), (2023, 4.2), (2024, 3.5), (2019, 3.5)):
            self.assertEqual(MortgageCalculator.estimate_interest_rate(year), rate, year)
        self.assertEqual(MortgageCalculator.estimate_interest_rate(), 3.5)


if __name__ == "__main__":
    unittest.main()
