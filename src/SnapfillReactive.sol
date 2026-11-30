// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @title SnapfillReactive (Reactive Network)
/// @notice Watches `Open` on the origin chain and `Filled` on the destination chain. When a fill on
///         the destination matches an order opened on the origin, it requests a callback that pays
///         the solver on the origin chain. Events can arrive in either order; a fill seen before its
///         order is held until the order appears. Each order is settled at most once.
contract SnapfillReactive is AbstractReactive {
    enum Stage {
        None, // nothing seen yet
        Opened, // Open seen on origin, no fill yet
        FillPending, // Filled seen on destination, Open not seen yet
        Settling // settlement callback requested
    }

    struct OrderTrack {
        Stage stage;
        address repayTo;
        uint256 fillTxHash;
        uint256 fillBlockNumber;
    }

    /// @notice topic0 of `Open(bytes32,address,(uint256,address,address,uint256,address,uint256,uint256,address,address,uint256,address,uint32))`.
    uint256 public constant OPEN_TOPIC_0 = uint256(
        keccak256(
            "Open(bytes32,address,(uint256,address,address,uint256,address,uint256,uint256,address,address,uint256,address,uint32))"
        )
    );

    /// @notice topic0 of `Filled(bytes32,address,address,uint256,address,address,uint256)`.
    uint256 public constant FILLED_TOPIC_0 =
        uint256(keccak256("Filled(bytes32,address,address,uint256,address,address,uint256)"));

    /// @notice Gas for the settlement callback. The callback proxy keeps ~150k of this for its own
    ///         accounting; `settle()` itself uses well under 100k.
    uint64 public constant CALLBACK_GAS_LIMIT = 500_000;

    uint256 public immutable ORIGIN_CHAIN_ID;
    uint256 public immutable DEST_CHAIN_ID;
    address public immutable OWNER;

    address public originSettler;
    address public destSettler;

    mapping(bytes32 => OrderTrack) public orders;

    event Configured(address originSettler, address destSettler);
    event OrderSeen(bytes32 indexed orderId, uint256 originTxHash);
    event FillHeld(bytes32 indexed orderId, address repayTo, uint256 fillTxHash);
    event SettlementRequested(bytes32 indexed orderId, address indexed repayTo, uint256 fillTxHash);
    event DuplicateIgnored(bytes32 indexed orderId, uint256 topic0, uint256 txHash);
    event FillRejected(
        bytes32 indexed orderId, uint256 fillTxHash, uint256 originChainId, address originSettler
    );

    error NotOwner();
    error AlreadyConfigured();
    error ZeroAddress();
    error NotSettling(Stage stage);

    modifier onlyOwner() {
        _onlyOwner();
        _;
    }

    function _onlyOwner() internal view {
        if (msg.sender != OWNER) revert NotOwner();
    }

    constructor(uint256 originChainId_, uint256 destChainId_) payable {
        OWNER = msg.sender;
        ORIGIN_CHAIN_ID = originChainId_;
        DEST_CHAIN_ID = destChainId_;
    }

    /// @notice One-time setup: records both settlers and subscribes to their events. Done after
    ///         deployment because the origin settler needs this contract's address first.
    function configure(address originSettler_, address destSettler_) external onlyOwner {
        if (originSettler != address(0)) revert AlreadyConfigured();
        if (originSettler_ == address(0) || destSettler_ == address(0)) revert ZeroAddress();
        originSettler = originSettler_;
        destSettler = destSettler_;

        SYSTEM.subscribe(
            ORIGIN_CHAIN_ID, originSettler_, OPEN_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            DEST_CHAIN_ID, destSettler_, FILLED_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );

        emit Configured(originSettler_, destSettler_);
    }

    /// @inheritdoc IReactive
    /// @dev Never reverts on unexpected logs: a revert is still billed, so it returns early instead.
    function react(LogRecord calldata log_) external onlySystem {
        // Both events have topic0 + two indexed params, i.e. LOG3.
        if (log_.opCode != 3) return;

        if (
            log_.chainId == ORIGIN_CHAIN_ID && log_.contractAddress == originSettler
                && log_.topic0 == OPEN_TOPIC_0
        ) {
            _onOpen(bytes32(log_.topic1), log_.txHash);
        } else if (
            log_.chainId == DEST_CHAIN_ID && log_.contractAddress == destSettler
                && log_.topic0 == FILLED_TOPIC_0
        ) {
            _onFilled(log_);
        }
    }

    /// @notice Re-requests the settlement callback for an order already marked as settling, in case
    ///         the first delivery failed (e.g. the origin settler was out of callback funds).
    ///         Safe to repeat: `settle()` on the origin pays at most once.
    function retrySettlement(bytes32 orderId) external onlyOwner {
        OrderTrack storage t = orders[orderId];
        if (t.stage != Stage.Settling) revert NotSettling(t.stage);
        _requestSettlement(orderId, t);
    }

    /// @notice Settles any outstanding debt to the system contract from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }

    function _onOpen(bytes32 orderId, uint256 txHash) internal {
        OrderTrack storage t = orders[orderId];
        if (t.stage == Stage.None) {
            t.stage = Stage.Opened;
            emit OrderSeen(orderId, txHash);
        } else if (t.stage == Stage.FillPending) {
            emit OrderSeen(orderId, txHash);
            t.stage = Stage.Settling;
            _requestSettlement(orderId, t);
        } else {
            emit DuplicateIgnored(orderId, OPEN_TOPIC_0, txHash);
        }
    }

    function _onFilled(LogRecord calldata log_) internal {
        bytes32 orderId = bytes32(log_.topic1);
        (address repayTo, uint256 originChainId, address originSettler_,,) =
            abi.decode(log_.data, (address, uint256, address, address, uint256));

        // The order terms (and so the order ID) name the origin chain and settler. Reject fills of
        // orders that belong to a different origin.
        if (originChainId != ORIGIN_CHAIN_ID || originSettler_ != originSettler) {
            emit FillRejected(orderId, log_.txHash, originChainId, originSettler_);
            return;
        }

        OrderTrack storage t = orders[orderId];
        if (t.stage == Stage.Settling || t.stage == Stage.FillPending) {
            emit DuplicateIgnored(orderId, FILLED_TOPIC_0, log_.txHash);
            return;
        }

        t.repayTo = repayTo;
        t.fillTxHash = log_.txHash;
        t.fillBlockNumber = log_.blockNumber;

        if (t.stage == Stage.Opened) {
            t.stage = Stage.Settling;
            _requestSettlement(orderId, t);
        } else {
            // Open not seen yet: hold the fill until it is.
            t.stage = Stage.FillPending;
            emit FillHeld(orderId, repayTo, log_.txHash);
        }
    }

    function _requestSettlement(bytes32 orderId, OrderTrack storage t) internal {
        bytes memory payload = abi.encodeWithSignature(
            "settle(address,bytes32,address,uint256,uint256,uint256)",
            address(0), // replaced by Reactive Network with this contract's address
            orderId,
            t.repayTo,
            DEST_CHAIN_ID,
            t.fillTxHash,
            t.fillBlockNumber
        );

        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: ORIGIN_CHAIN_ID,
                recipient: originSettler,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: payload
            })
        );

        emit SettlementRequested(orderId, t.repayTo, t.fillTxHash);
    }
}
