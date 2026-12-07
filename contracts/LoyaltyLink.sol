// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @notice A shared points ledger for independent partner programmes.
/// @dev Purchases and partner obligations are denominated in euro cents. No funds move on-chain.
contract LoyaltyLink {
    error InvalidConfiguration();
    error NotAdmin();
    error UnauthorisedPartner();
    error InvalidRate();
    error RouteUnavailable();
    error ZeroExchangeOutput();
    error MinimumOutputNotMet();
    error InsufficientPoints();
    error InvalidPurchase();
    error PurchaseNotFound();
    error PurchaseAlreadyCompleted();
    error WrongCustomer();
    error WrongPartner();
    error AlreadyRedeemed();
    error InvalidDiscount();

    event PurchaseCreated(uint256 indexed purchaseId, address indexed partner, address indexed customer, uint256 priceCents);
    event PointsRedeemed(uint256 indexed purchaseId, address indexed partner, address indexed customer, uint256 points, uint256 discountCents);
    event PurchaseCompleted(uint256 indexed purchaseId, address indexed partner, address indexed customer, uint256 paidCents, uint256 pointsEarned);
    event PointsExchanged(address indexed customer, address indexed fromPartner, address indexed toPartner, uint256 pointsIn, uint256 pointsOut, uint256 compensationCents);

    struct Rate {
        uint256 numerator;
        uint256 denominator;
    }

    struct Purchase {
        address partner;
        address customer;
        uint256 priceCents;
        uint256 discountCents;
        uint256 redeemedPoints;
        bool completed;
    }

    address private immutable admin;
    uint256 private immutable earnPointsPerEuro;
    uint256 private immutable maxPointsPerPurchase;
    uint256 private nextPurchaseId = 1;

    mapping(address partner => uint256 cents) public redemptionCentsPerPoint;
    mapping(address customer => mapping(address partner => uint256 points)) public balanceOf;
    mapping(address fromPartner => mapping(address toPartner => uint256 cents)) public obligationOf;
    mapping(address fromPartner => mapping(address toPartner => Rate)) private rates;
    mapping(uint256 purchaseId => Purchase) private purchases;

    constructor(
        address[] memory partnerAccounts,
        uint256[] memory redemptionValues,
        uint256 pointsPerEuro,
        uint256 issuanceCap
    ) {
        if (
            partnerAccounts.length == 0 || partnerAccounts.length != redemptionValues.length
                || pointsPerEuro == 0 || issuanceCap == 0
        ) revert InvalidConfiguration();

        admin = msg.sender;
        earnPointsPerEuro = pointsPerEuro;
        maxPointsPerPurchase = issuanceCap;

        for (uint256 i = 0; i < partnerAccounts.length; i++) {
            address partner = partnerAccounts[i];
            uint256 value = redemptionValues[i];
            if (partner == address(0) || value == 0 || redemptionCentsPerPoint[partner] != 0) {
                revert InvalidConfiguration();
            }
            redemptionCentsPerPoint[partner] = value;
        }
    }

    function setRate(address fromPartner, address toPartner, uint256 numerator, uint256 denominator) external {
        if (msg.sender != admin) revert NotAdmin();
        if (redemptionCentsPerPoint[fromPartner] == 0 || redemptionCentsPerPoint[toPartner] == 0) {
            revert UnauthorisedPartner();
        }
        if (fromPartner == toPartner || numerator == 0 || denominator == 0) revert InvalidRate();
        rates[fromPartner][toPartner] = Rate(numerator, denominator);
    }

    function rateOf(address fromPartner, address toPartner) external view returns (uint256 numerator, uint256 denominator) {
        Rate storage rate = rates[fromPartner][toPartner];
        return (rate.numerator, rate.denominator);
    }

    function quoteExchange(address fromPartner, address toPartner, uint256 pointsIn)
        public
        view
        returns (uint256 pointsOut, uint256 compensationCents)
    {
        Rate storage rate = rates[fromPartner][toPartner];
        if (rate.denominator == 0) revert RouteUnavailable();
        pointsOut = pointsIn * rate.numerator / rate.denominator;
        compensationCents = pointsOut * redemptionCentsPerPoint[toPartner];
    }

    function exchange(address fromPartner, address toPartner, uint256 pointsIn, uint256 minPointsOut) external {
        (uint256 pointsOut, uint256 compensationCents) = quoteExchange(fromPartner, toPartner, pointsIn);
        if (pointsOut == 0) revert ZeroExchangeOutput();
        if (pointsOut < minPointsOut) revert MinimumOutputNotMet();

        uint256 sourceBalance = balanceOf[msg.sender][fromPartner];
        if (sourceBalance < pointsIn) revert InsufficientPoints();

        balanceOf[msg.sender][fromPartner] = sourceBalance - pointsIn;
        balanceOf[msg.sender][toPartner] += pointsOut;
        obligationOf[fromPartner][toPartner] += compensationCents;
        emit PointsExchanged(msg.sender, fromPartner, toPartner, pointsIn, pointsOut, compensationCents);
    }

    function createPurchase(address customer, uint256 priceCents) external {
        if (redemptionCentsPerPoint[msg.sender] == 0) revert UnauthorisedPartner();
        if (customer == address(0) || priceCents == 0) revert InvalidPurchase();

        uint256 purchaseId = nextPurchaseId++;
        purchases[purchaseId] = Purchase(msg.sender, customer, priceCents, 0, 0, false);
        emit PurchaseCreated(purchaseId, msg.sender, customer, priceCents);
    }

    function purchaseOf(uint256 purchaseId)
        external
        view
        returns (address partner, address customer, uint256 priceCents, uint256 discountCents, uint256 redeemedPoints, bool completed)
    {
        Purchase storage purchase = purchases[purchaseId];
        return (
            purchase.partner,
            purchase.customer,
            purchase.priceCents,
            purchase.discountCents,
            purchase.redeemedPoints,
            purchase.completed
        );
    }

    function redeem(uint256 purchaseId, uint256 points) external {
        Purchase storage purchase = _openPurchase(purchaseId);
        if (msg.sender != purchase.customer) revert WrongCustomer();
        if (purchase.redeemedPoints != 0) revert AlreadyRedeemed();

        uint256 centsPerPoint = redemptionCentsPerPoint[purchase.partner];
        uint256 pointsWithinPrice = purchase.priceCents / centsPerPoint;
        uint256 pointsToCoverPrice = pointsWithinPrice;
        if (purchase.priceCents % centsPerPoint != 0) pointsToCoverPrice++;
        if (points == 0 || points > pointsToCoverPrice) revert InvalidDiscount();

        uint256 balance = balanceOf[msg.sender][purchase.partner];
        if (balance < points) revert InsufficientPoints();

        uint256 discountCents = points == pointsToCoverPrice ? purchase.priceCents : points * centsPerPoint;
        balanceOf[msg.sender][purchase.partner] = balance - points;
        purchase.redeemedPoints = points;
        purchase.discountCents = discountCents;
        emit PointsRedeemed(purchaseId, purchase.partner, msg.sender, points, discountCents);
    }

    function completePurchase(uint256 purchaseId) external {
        Purchase storage purchase = _openPurchase(purchaseId);
        if (msg.sender != purchase.partner) revert WrongPartner();
        purchase.completed = true;

        uint256 paidCents = purchase.priceCents - purchase.discountCents;
        uint256 pointsEarned = paidCents * earnPointsPerEuro / 100;
        if (pointsEarned > maxPointsPerPurchase) pointsEarned = maxPointsPerPurchase;
        balanceOf[purchase.customer][purchase.partner] += pointsEarned;
        emit PurchaseCompleted(purchaseId, purchase.partner, purchase.customer, paidCents, pointsEarned);
    }

    function _openPurchase(uint256 purchaseId) private view returns (Purchase storage purchase) {
        purchase = purchases[purchaseId];
        if (purchase.partner == address(0)) revert PurchaseNotFound();
        if (purchase.completed) revert PurchaseAlreadyCompleted();
    }
}
