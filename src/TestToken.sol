// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestToken
/// @notice Testnet-only dollar token for the SNAPFILL demo. Anyone can mint up to 10,000 per call.
///         It has no value and is not a real stablecoin.
contract TestToken is ERC20 {
    uint256 public constant MAX_MINT = 10_000e6;

    error MintTooLarge();

    constructor() ERC20("Snapfill Test Dollar", "sfUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        if (amount > MAX_MINT) revert MintTooLarge();
        _mint(to, amount);
    }
}
