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

    // Each expiry timestamp is a bucket in an ordered linked list.
    struct PointLot {
        uint256 points;
        uint256 next;
    }

    struct PointWallet {
        uint256 first;
        uint256 last;
        mapping(uint256 => PointLot) lots;
    }

    uint256 public constant POINT_VALIDITY = 365 days;
    mapping(address => uint256) public pointValidity;

    event PointValidityUpdated(address indexed partner, uint256 validityDays);

    address private immutable admin;
    uint256 private immutable earnPointsPerEuro;
    uint256 private nextPurchaseId = 1;

    mapping(address partner => uint256 cents) public redemptionCentsPerPoint;
    mapping(address customer => mapping(address partner => PointWallet)) private pointWallets;
    mapping(address fromPartner => mapping(address toPartner => uint256 cents)) public obligationOf;
    mapping(address fromPartner => mapping(address toPartner => Rate)) private rates;
    mapping(uint256 purchaseId => Purchase) private purchases;

    constructor(
        address[] memory partnerAccounts,
        uint256[] memory redemptionValues,
        uint256 pointsPerEuro
    ) {
        if (
            partnerAccounts.length == 0 || partnerAccounts.length != redemptionValues.length
                || pointsPerEuro == 0
        ) revert InvalidConfiguration();

        admin = msg.sender;
        earnPointsPerEuro = pointsPerEuro;

        for (uint256 i = 0; i < partnerAccounts.length; i++) {
            address partner = partnerAccounts[i];
            uint256 value = redemptionValues[i];
            if (partner == address(0) || value == 0 || redemptionCentsPerPoint[partner] != 0) {
                revert InvalidConfiguration();
            }
            redemptionCentsPerPoint[partner] = value;
            pointValidity[partner] = POINT_VALIDITY;
        }
    }

    function setPointValidity(uint256 validityDays) external {
        if (redemptionCentsPerPoint[msg.sender] == 0)
            revert UnauthorisedPartner();

        if (validityDays == 0 || validityDays > 3650)
            revert InvalidConfiguration();

        pointValidity[msg.sender] = validityDays * 1 days;

        emit PointValidityUpdated(msg.sender, validityDays);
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

    function balanceOf(address customer, address partner) public view returns (uint256 balance) {
        PointWallet storage wallet = pointWallets[customer][partner];
        for (uint256 expiry = wallet.first; expiry != 0; expiry = wallet.lots[expiry].next) {
            if (expiry > block.timestamp) balance += wallet.lots[expiry].points;
        }
    }

    function nextExpiry(address customer, address partner) external view returns (uint256 expiresAt, uint256 points) {
        PointWallet storage wallet = pointWallets[customer][partner];
        expiresAt = wallet.first;
        while (expiresAt != 0 && expiresAt <= block.timestamp) {
            expiresAt = wallet.lots[expiresAt].next;
        }
        if (expiresAt != 0) points = wallet.lots[expiresAt].points;
    }

    function exchange(address fromPartner, address toPartner, uint256 pointsIn, uint256 minPointsOut) external {
        (uint256 pointsOut, uint256 compensationCents) = quoteExchange(fromPartner, toPartner, pointsIn);
        if (pointsOut == 0) revert ZeroExchangeOutput();
        if (pointsOut < minPointsOut) revert MinimumOutputNotMet();

        _discardExpired(pointWallets[msg.sender][toPartner]);
        _spend(msg.sender, fromPartner, pointsIn, toPartner);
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

        _spend(msg.sender, purchase.partner, points, address(0));

        uint256 discountCents = points == pointsToCoverPrice ? purchase.priceCents : points * centsPerPoint;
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
        PointWallet storage wallet = pointWallets[purchase.customer][purchase.partner];
        _discardExpired(wallet);
        _credit(wallet, block.timestamp + pointValidity[purchase.partner], pointsEarned);
        emit PurchaseCompleted(purchaseId, purchase.partner, purchase.customer, paidCents, pointsEarned);
    }

    function _discardExpired(PointWallet storage wallet) private {
        while (wallet.first != 0 && wallet.first <= block.timestamp) {
            _removeFirst(wallet);
        }
    }

    function _removeFirst(PointWallet storage wallet) private {
        uint256 expiry = wallet.first;
        wallet.first = wallet.lots[expiry].next;
        delete wallet.lots[expiry];
        if (wallet.first == 0) wallet.last = 0;
    }

    function _credit(PointWallet storage wallet, uint256 expiry, uint256 points) private {
        if (points == 0) return;
        if (wallet.lots[expiry].points != 0) {
            wallet.lots[expiry].points += points;
            return;
        }

        wallet.lots[expiry].points = points;
        if (wallet.first == 0) {
            wallet.first = expiry;
            wallet.last = expiry;
        } else if (expiry < wallet.first) {
            wallet.lots[expiry].next = wallet.first;
            wallet.first = expiry;
        } else if (expiry > wallet.last) {
            wallet.lots[wallet.last].next = expiry;
            wallet.last = expiry;
        } else {
            uint256 previous = wallet.first;
            while (wallet.lots[previous].next < expiry) {
                previous = wallet.lots[previous].next;
            }
            wallet.lots[expiry].next = wallet.lots[previous].next;
            wallet.lots[previous].next = expiry;
        }
    }

    // Consume earliest-expiring points first. Exchanged points retain their expiry.
    // Allocate rounding across lots from the earliest expiry, without changing the total quote.
    function _spend(address customer, address partner, uint256 remaining, address destination) private {
        PointWallet storage source = pointWallets[customer][partner];
        Rate storage rate = rates[partner][destination];
        _discardExpired(source);
        while (remaining != 0) {
            uint256 expiry = source.first;
            if (expiry == 0) revert InsufficientPoints();
            PointLot storage lot = source.lots[expiry];
            uint256 spent = remaining < lot.points ? remaining : lot.points;
            if (destination != address(0)) {
                uint256 output = remaining * rate.numerator / rate.denominator
                    - (remaining - spent) * rate.numerator / rate.denominator;
                _credit(pointWallets[customer][destination], expiry, output);
            }
            remaining -= spent;
            lot.points -= spent;
            if (lot.points == 0) _removeFirst(source);
        }
    }

    function _openPurchase(uint256 purchaseId) private view returns (Purchase storage purchase) {
        purchase = purchases[purchaseId];
        if (purchase.partner == address(0)) revert PurchaseNotFound();
        if (purchase.completed) revert PurchaseAlreadyCompleted();
    }
}
